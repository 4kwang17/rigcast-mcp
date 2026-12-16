import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { inflateRawSync } from 'node:zlib';

export interface SpineModelFiles {
  kind: 'spine';
  skeleton: string;
  atlas: string;
  binary: boolean;
  version: string;
  root: string;          // folder served to the page (common parent of skeleton and atlas)
  mappingPath: string;   // default sidecar mapping path
}

export interface Live2DModelFiles {
  kind: 'live2d';
  model3: string;
  root: string;
  settings: any;         // parsed model3.json
  mappingPath: string;
}

export type ModelFiles = SpineModelFiles | Live2DModelFiles;

/** What a LivLiv `model.json` says about itself (read in Node, before the page loads it). */
export interface LivLivManifest {
  format: string;          // "livliv-model", or "livemaker-puppet" for packages from before format 4
  version: number;
  name: string;
  canvas: [number, number];
  expressions: string[];
  fullBody: boolean;
  meta: { author?: unknown; license?: unknown; watermark?: unknown } | null;
  watermark: unknown;      // legacy (v3) top-level mark
}

/** PNGTuber picture slots, as @livliv-dev/player's PngBody names them. */
export const PNG_SLOTS = ['closed', 'open', 'blink', 'blink-open'] as const;
export type PngSlot = typeof PNG_SLOTS[number];

/** Characters played by @livliv-dev/player: a .livliv package (a ZIP), its folder (model.json + textures/), a layered PSD
 *  (imported once into a cached package) or a PNGTuber set (closed / open pictures, optional blink). */
export interface LivLivModelFiles {
  kind: 'livliv';
  source: 'package' | 'folder' | 'psd' | 'pngtuber';
  file: string;            // the package, model.json, PSD, or the PNGTuber's closed picture
  root: string;            // folder served to the page
  manifest?: LivLivManifest;               // package / folder
  pictures?: Partial<Record<PngSlot, string>>; // pngtuber: slot -> absolute path
  mappingPath: string;
}

/** Every character rigcast renders. */
export type CharacterFiles = ModelFiles | LivLivModelFiles;
export type ModelKind = CharacterFiles['kind'];

/** Reads the editor version from a binary .skel header (3.x: string hash then version; 4.x: 8-byte hash then version). */
export function skelBinaryVersion(buf: Uint8Array): string | null {
  const readVarint = (pos: number): [number, number] => {
    let v = 0, shift = 0, p = pos;
    for (let i = 0; i < 5 && p < buf.length; i++) {
      const b = buf[p++];
      v |= (b & 0x7f) << shift;
      if (!(b & 0x80)) break;
      shift += 7;
    }
    return [v, p];
  };
  const readString = (pos: number): [string | null, number] => {
    const [len, p] = readVarint(pos);
    if (len === 0) return [null, p];
    const n = len - 1;
    if (n < 0 || n > 64 || p + n > buf.length) return [null, p];
    return [Buffer.from(buf.subarray(p, p + n)).toString('utf8'), p + n];
  };
  const isVer = (s: string | null) => !!s && /^\d+\.\d+\.\d+/.test(s);
  // 4.x: 8 bytes of hash, then the version string
  const [v4] = readString(8);
  if (isVer(v4)) return v4!;
  // 3.x: hash string, then the version string
  const [, p] = readString(0);
  const [v3] = readString(p);
  if (isVer(v3)) return v3!;
  return null;
}

function findAtlas(skel: string): string | null {
  const dir = dirname(skel);
  let stem = basename(skel).replace(/\.(skel\.bytes|skel|json|bytes)$/i, '');
  const cands = [`${stem}.atlas`, `${stem}.atlas.txt`, `${stem.replace(/-(pro|ess)$/i, '')}.atlas`, `${stem.replace(/-(pro|ess)$/i, '')}-pma.atlas`];
  for (const c of cands) if (existsSync(join(dir, c))) return join(dir, c);
  const all = readdirSync(dir).filter((f) => /\.atlas(\.txt)?$/i.test(f));
  if (all.length === 1) return join(dir, all[0]);
  if (all.length > 1) {
    stem = stem.toLowerCase();
    const best = all.find((f) => f.toLowerCase().startsWith(stem.slice(0, Math.max(3, stem.length - 4))));
    return join(dir, best || all[0]);
  }
  return null;
}

function commonRoot(a: string, b: string): string {
  const pa = resolve(a).split(sep), pb = resolve(b).split(sep);
  const out: string[] = [];
  for (let i = 0; i < Math.min(pa.length, pb.length) && pa[i] === pb[i]; i++) out.push(pa[i]);
  return out.join(sep) || sep;
}

function sidecar(file: string): string {
  return file.replace(/\.(model3\.json|skel\.bytes|skel|json|bytes)$/i, '') + '.rigcast.json';
}

/** A package's or PSD's mapping file keeps the whole file name ("hero.psd.rigcast.json"): artists often keep hero.psd
 *  beside the hero.json / hero.atlas exported from it, and that Spine export's mapping is "hero.rigcast.json". */
function packageSidecar(file: string): string {
  return `${file}.rigcast.json`;
}

/** Resolve a Spine / Live2D model path (file or folder). A LivLiv package, layered PSD or PNGTuber set is refused with a
 *  message pointing at resolveCharacter(), which takes every format. */
export function resolveModel(input: string, atlasOverride?: string): ModelFiles {
  const f = resolveCharacter(input, atlasOverride);
  if (f.kind === 'livliv') {
    throw new Error(`${input} is a ${LIVLIV_SOURCE_LABEL[f.source]}: it plays through @livliv-dev/player (inspect_model, render_clip, render_still)`);
  }
  return f;
}

const LIVLIV_SOURCE_LABEL: Record<LivLivModelFiles['source'], string> = {
  package: 'LivLiv package', folder: 'LivLiv model folder', psd: 'layered PSD', pngtuber: 'PNGTuber set',
};

/** Resolve any character path (file or folder) to the files rigcast needs. Spine and Live2D are found first, exactly as
 *  before; LivLiv packages, layered PSDs and PNGTuber sets are recognised by their content (a manifest's format field,
 *  a ZIP holding one, the PSD signature, picture signatures plus the closed / open naming), never by extension alone. */
export function resolveCharacter(input: string, atlasOverride?: string): CharacterFiles {
  let p = resolve(input);
  if (!existsSync(p)) throw new Error(`model not found: ${input}`);
  if (statSync(p).isDirectory()) {
    const files = readdirSync(p);
    const m3 = files.find((f) => f.endsWith('.model3.json'));
    if (m3) p = join(p, m3);
    else {
      const skel = files.find((f) => /\.skel(\.bytes)?$/i.test(f))
        || files.find((f) => f.endsWith('.json') && !f.endsWith('.rigcast.json') && isSpineJson(join(p, f)));
      if (skel) p = join(p, skel);
      else {
        const ll = livlivInFolder(p);
        if (ll) return ll;
        throw new Error(`no .model3.json, .skel, Spine .json, LivLiv model.json / .livliv, layered .psd or PNGTuber closed/open pictures in ${input}`);
      }
    }
  }
  if (p.endsWith('.moc3')) {
    const dir = dirname(p);
    const m3 = readdirSync(dir).find((f) => f.endsWith('.model3.json'));
    if (!m3) throw new Error('found .moc3 but no .model3.json next to it');
    p = join(dir, m3);
  }
  if (p.endsWith('.model3.json')) {
    const settings = JSON.parse(readFileSync(p, 'utf8'));
    return { kind: 'live2d', model3: p, root: dirname(p), settings, mappingPath: sidecar(p) };
  }
  const ext = extname(p).toLowerCase();
  if (ext === '.json') {
    const j = JSON.parse(readFileSync(p, 'utf8'));
    if (j.FileReferences) return { kind: 'live2d', model3: p, root: dirname(p), settings: j, mappingPath: sidecar(p) };
    if (!j.skeleton || !j.bones) {
      const man = livlivManifest(j);
      if (man) return { kind: 'livliv', source: 'folder', file: p, root: dirname(p), manifest: man, mappingPath: sidecar(p) };
      throw new Error(`${input} is neither a Spine skeleton JSON, a Live2D model3.json nor a LivLiv model.json`);
    }
    const atlas = atlasOverride ? resolve(atlasOverride) : findAtlas(p);
    if (!atlas) throw new Error(`no .atlas found next to ${input}; pass atlas explicitly`);
    return { kind: 'spine', skeleton: p, atlas, binary: false, version: String(j.skeleton.spine || ''), root: commonRoot(dirname(p), dirname(atlas)), mappingPath: sidecar(p) };
  }
  if (ext === '.skel' || p.endsWith('.skel.bytes') || ext === '.bytes') {
    const version = skelBinaryVersion(readFileSync(p).subarray(0, 256));
    if (!version) throw new Error(`could not read the Spine version from ${input}`);
    const atlas = atlasOverride ? resolve(atlasOverride) : findAtlas(p);
    if (!atlas) throw new Error(`no .atlas found next to ${input}; pass atlas explicitly`);
    return { kind: 'spine', skeleton: p, atlas, binary: true, version, root: commonRoot(dirname(p), dirname(atlas)), mappingPath: sidecar(p) };
  }
  const ll = livlivFile(p);
  if (ll) return ll;
  throw new Error(`unsupported model file: ${input} (expected .skel, Spine .json, .model3.json, .moc3, a .livliv package or its model.json, a layered .psd, or a PNGTuber's closed/open picture)`);
}

// ---------------------------------------------------------------- LivLiv / PSD / PNGTuber sniffing

function head(file: string, n: number): Buffer {
  const fd = openSync(file, 'r');
  try {
    const b = Buffer.alloc(n);
    const got = readSync(fd, b, 0, n, 0);
    return b.subarray(0, got);
  } finally { closeSync(fd); }
}

const isZip = (b: Buffer) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && ((b[2] === 3 && b[3] === 4) || (b[2] === 5 && b[3] === 6));
const isPsd = (b: Buffer) => b.length >= 6 && b.toString('latin1', 0, 4) === '8BPS' && b.readUInt16BE(4) === 1;
const isPicture = (b: Buffer) =>
  (b.length >= 8 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a)          // PNG
  || (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') // WebP
  || (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff);                             // JPEG

/** A LivLiv model.json's own description of itself, or null when the object is not one. Format 4 says
 *  `"format": "livliv-model"`; packages from before it say "livemaker-puppet" (or nothing, with a canvas and layers). */
export function livlivManifest(j: any): LivLivManifest | null {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  const fmt = j.format;
  const legacy = fmt === undefined && Array.isArray(j.layers) && Array.isArray(j.canvas) && j.layers.every((l: any) => l && typeof l.texture === 'string');
  if (fmt !== 'livliv-model' && fmt !== 'livemaker-puppet' && !legacy) return null;
  return {
    format: fmt ?? 'livemaker-puppet',
    version: typeof j.version === 'number' ? j.version : 3,
    name: typeof j.name === 'string' ? j.name : '',
    canvas: Array.isArray(j.canvas) ? [Number(j.canvas[0]), Number(j.canvas[1])] : [0, 0],
    expressions: Array.isArray(j.expressions) ? j.expressions.map((e: any) => String(e?.id)) : (j.layers || []).some((l: any) => l?.id === 'expr_smile') ? ['smile'] : [],
    fullBody: Array.isArray(j.requires) && j.requires.includes('full_body'),
    meta: j.meta && typeof j.meta === 'object' ? { author: j.meta.author, license: j.meta.license, watermark: j.meta.watermark } : null,
    watermark: j.watermark ?? null,
  };
}

/** model.json inside a ZIP (stored or deflated), at the root or one folder down, as the player picks it (the shallowest). */
export function zipModelJson(file: string): any | null {
  const buf = readFileSync(file);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  let best: { depth: number; method: number; size: number; usize: number; local: number } | null = null;
  for (let k = 0; k < count && off + 46 <= buf.length; k++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) return null;
    const method = buf.readUInt16LE(off + 10), size = buf.readUInt32LE(off + 20), usize = buf.readUInt32LE(off + 24);
    const nl = buf.readUInt16LE(off + 28), el = buf.readUInt16LE(off + 30), cl = buf.readUInt16LE(off + 32), local = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nl).replace(/\\/g, '/');
    off += 46 + nl + el + cl;
    if (name.startsWith('__MACOSX/')) continue;
    const parts = name.split('/');
    if (parts[parts.length - 1] !== 'model.json' || parts.length > 2) continue;
    if (!best || parts.length - 1 < best.depth) best = { depth: parts.length - 1, method, size, usize, local };
  }
  if (!best || best.usize > 4 * 2 ** 20) return null;
  const l = best.local;
  if (buf.readUInt32LE(l) !== 0x04034b50) return null;
  const start = l + 30 + buf.readUInt16LE(l + 26) + buf.readUInt16LE(l + 28);
  const raw = buf.subarray(start, start + best.size);
  const data = best.method === 0 ? raw : best.method === 8 ? inflateRawSync(raw) : null;
  if (!data) return null;
  try { return JSON.parse(data.toString('utf8')); } catch { return null; }
}

/** PNGTuber slot of a picture file name: the stem is the slot ("closed.png") or ends with it after a separator
 *  ("kyu-closed.png", "me_blink-open.webp"). */
export function pngSlot(name: string): PngSlot | null {
  const stem = name.replace(/\.[^.]*$/, '').toLowerCase().replace(/[\s_]+/g, '-');
  for (const slot of ['blink-open', 'closed', 'open', 'blink'] as const) {
    if (stem === slot || stem.endsWith(`-${slot}`)) {
      if (slot === 'open' && /(^|-)blink-open$/.test(stem)) continue;
      return slot;
    }
  }
  return null;
}

/** Pixel size from a PNG / WebP / JPEG header (null when it cannot be read). */
export function pictureSize(file: string): [number, number] | null {
  const b = head(file, 64 * 1024);
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47) return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (b.length >= 30 && b.toString('latin1', 0, 4) === 'RIFF') {
    const chunk = b.toString('latin1', 12, 16);
    if (chunk === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
    if (chunk === 'VP8L') { const v = b.readUInt32LE(21); return [1 + (v & 0x3fff), 1 + ((v >> 14) & 0x3fff)]; }
    if (chunk === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return null;
}

/** A folder is a PNGTuber set when it holds a "closed" and an "open" picture (by name, checked as real pictures by their
 *  signature) of the same pixel size: a PNGTuber's pictures are whole characters drawn on one canvas. */
function pngtuberIn(dir: string): LivLivModelFiles | null {
  const pics: Partial<Record<PngSlot, string>> = {};
  for (const f of readdirSync(dir)) {
    const slot = pngSlot(f);
    if (!slot) continue;
    const full = join(dir, f);
    if (!statSync(full).isFile() || !isPicture(head(full, 16))) continue;
    if (pics[slot]) throw new Error(`two PNGTuber "${slot}" pictures in ${dir}: ${basename(pics[slot]!)} and ${f}`);
    pics[slot] = full;
  }
  if (!pics.closed || !pics.open) return null;
  const a = pictureSize(pics.closed), b = pictureSize(pics.open);
  if (!a || !b || a[0] !== b[0] || a[1] !== b[1]) return null;
  return { kind: 'livliv', source: 'pngtuber', file: pics.closed, root: dir, pictures: pics, mappingPath: join(dir, 'pngtuber.rigcast.json') };
}

function livlivFile(p: string): LivLivModelFiles | null {
  const b = head(p, 16);
  if (isZip(b)) {
    const man = livlivManifest(zipModelJson(p));
    return man ? { kind: 'livliv', source: 'package', file: p, root: dirname(p), manifest: man, mappingPath: packageSidecar(p) } : null;
  }
  if (isPsd(b)) return { kind: 'livliv', source: 'psd', file: p, root: dirname(p), mappingPath: packageSidecar(p) };
  if (isPicture(b) && pngSlot(basename(p))) return pngtuberIn(dirname(p));
  return null;
}

function livlivInFolder(dir: string): LivLivModelFiles | null {
  const mj = join(dir, 'model.json');
  if (existsSync(mj)) {
    try {
      const man = livlivManifest(JSON.parse(readFileSync(mj, 'utf8')));
      if (man) return { kind: 'livliv', source: 'folder', file: mj, root: dir, manifest: man, mappingPath: sidecar(mj) };
    } catch { /* not JSON: keep looking */ }
  }
  const files = readdirSync(dir).filter((f) => !f.startsWith('.') && statSync(join(dir, f)).isFile());
  const found: LivLivModelFiles[] = [];
  for (const f of files) {
    if (pngSlot(f)) continue; // a PNGTuber picture is judged with its set below
    const ll = livlivFile(join(dir, f));
    if (ll) found.push(ll);
  }
  if (found.length > 1) throw new Error(`more than one character in ${dir} (${found.map((x) => basename(x.file)).join(', ')}): pass the file itself`);
  if (found.length === 1) return found[0];
  return pngtuberIn(dir);
}

function isSpineJson(f: string): boolean {
  try {
    const head = readFileSync(f, 'utf8').slice(0, 400);
    return /"skeleton"\s*:/.test(head);
  } catch { return false; }
}

export function relUrl(root: string, file: string): string {
  return relative(root, file).split(sep).map(encodeURIComponent).join('/');
}

/** Live2D: expression list with parameter targets (read from the exp3.json files) and motion groups. */
export function live2dCatalog(m: Live2DModelFiles): {
  expressions: { name: string; file: string; params: { id: string; value: number; blend?: string }[] }[];
  motions: Record<string, { index: number; file: string }[]>;
  lipSyncIds: string[];
  eyeBlinkIds: string[];
} {
  const fr = m.settings.FileReferences || {};
  const expressions = (fr.Expressions || []).map((e: any) => {
    let params: any[] = [];
    try { params = JSON.parse(readFileSync(join(m.root, e.File), 'utf8')).Parameters || []; } catch { /* missing file */ }
    return { name: e.Name, file: e.File, params: params.map((q) => ({ id: q.Id, value: q.Value, blend: q.Blend })) };
  });
  const motions: Record<string, { index: number; file: string }[]> = {};
  for (const [g, list] of Object.entries(fr.Motions || {})) motions[g] = (list as any[]).map((x, i) => ({ index: i, file: x.File }));
  const groups = m.settings.Groups || [];
  const ids = (n: string) => (groups.find((g: any) => g.Name === n)?.Ids || []) as string[];
  return { expressions, motions, lipSyncIds: ids('LipSync'), eyeBlinkIds: ids('EyeBlink') };
}

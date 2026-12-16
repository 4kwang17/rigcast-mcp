import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';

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

/** Resolve a model path (file or folder) to the files rigcast needs. */
export function resolveModel(input: string, atlasOverride?: string): ModelFiles {
  let p = resolve(input);
  if (!existsSync(p)) throw new Error(`model not found: ${input}`);
  if (statSync(p).isDirectory()) {
    const files = readdirSync(p);
    const m3 = files.find((f) => f.endsWith('.model3.json'));
    if (m3) p = join(p, m3);
    else {
      const skel = files.find((f) => /\.skel(\.bytes)?$/i.test(f))
        || files.find((f) => f.endsWith('.json') && !f.endsWith('.rigcast.json') && isSpineJson(join(p, f)));
      if (!skel) throw new Error(`no .model3.json, .skel or Spine .json in ${input}`);
      p = join(p, skel);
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
    if (!j.skeleton || !j.bones) throw new Error(`${input} is neither a Spine skeleton JSON nor a Live2D model3.json`);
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
  throw new Error(`unsupported model file: ${input} (expected .skel, Spine .json, .model3.json or .moc3)`);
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

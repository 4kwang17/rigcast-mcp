// Characters played by @livliv-dev/player 0.7.2 (Apache-2.0): .livliv packages and their folders, layered PSDs and
// PNGTuber sets. Node's half: the mapping proposal, the PSD import cache, and loading the character into
// page/livliv-stage.js. No Spine or Live2D code is involved on this path.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import type { Stage } from './browser.js';
import type { Emotion } from './emotion.js';
import { FFMPEG, run } from './encode.js';
import { loadMapping, type Action, type Mapping } from './mapping.js';
import { relUrl, type LivLivModelFiles } from './model.js';
import { cacheDir } from './paths.js';
import type { Placement } from './presets.js';
import { LIVLIV_PLAYER_VERSION, livlivInstalledVersion } from './runtimes.js';

/** rigcast emotion -> LivLiv standard expression ids (FORMAT.md, appendix A), first one the model has wins.
 *  thinking and neutral show no expression. */
export const LIVLIV_EXPRESSIONS: Record<'happy' | 'embarrassed' | 'angry' | 'sad' | 'surprised', readonly string[]> = {
  happy: ['smile', 'laugh'],
  embarrassed: ['shy'],
  angry: ['angry', 'puffed'],
  sad: ['sad'],
  surprised: ['surprised'],
};

/** The player's short moves (act()): a script line's `motion` may name one. */
export const LIVLIV_ACTIONS = ['nod', 'shake', 'tilt', 'hop', 'shy'] as const;

export const LIVLIV_MOUTH = { mode: 'parameter', openParam: 'mouthOpen', formParam: 'vowel' } as const;

export type LivLivSource = LivLivModelFiles['source'];

/** Propose a mapping from the expression ids a LivLiv character has. Every emotion whose standard id is missing gets a
 *  warning naming that id (the line then falls back as emotionAction does: surprised -> happy, angry -> sad, ...).
 *  `mouthHiddenBy` lists the expressions the model draws without its talking mouth (LivLiv's PSD importer swaps in a
 *  still smile mouth for "smile"): an emotion takes the next id of its list rather than one of those, so its lines keep
 *  their lip sync, and when it has no other id a warning says the lip sync stops while it shows. */
export function proposeLivLivMapping(expressionIds: string[], source: LivLivSource = 'package', mouthHiddenBy: string[] = []): { mapping: Mapping; warnings: string[] } {
  const have = new Set(expressionIds);
  const emotions: Partial<Record<Emotion, Action>> = { neutral: { expression: null }, thinking: { expression: null } };
  const warnings: string[] = [];
  const motions: Record<string, Action> = {};
  for (const a of LIVLIV_ACTIONS) if (a !== 'shy' || source !== 'pngtuber') motions[a] = { motion: { group: a, index: 0 } };
  const notes: string[] = [];
  if (source === 'pngtuber') {
    for (const e of Object.keys(LIVLIV_EXPRESSIONS)) emotions[e as Emotion] = { expression: null };
    notes.push('a PNGTuber has no expressions: emotions change nothing; gestures (nod, shake, tilt, hop), blinks (with a blink picture) and the mouth play');
  } else {
    const mute = new Set(mouthHiddenBy);
    for (const [emo, ids] of Object.entries(LIVLIV_EXPRESSIONS) as [Emotion, readonly string[]][]) {
      const id = ids.find((x) => have.has(x) && !mute.has(x)) ?? ids.find((x) => have.has(x));
      if (id) {
        emotions[emo] = { expression: id };
        if (mute.has(id)) warnings.push(`emotion "${emo}" shows "${id}", which this model draws with a still mouth: no lip sync while it shows`);
        else if (id !== ids[0]) notes.push(`"${emo}" uses "${id}": ${have.has(ids[0]) ? `"${ids[0]}" would hide this model's talking mouth` : `this model has no "${ids[0]}" expression`}`);
      } else {
        warnings.push(`LivLiv expression "${ids[0]}" is not in this model: emotion "${emo}" is unmapped (its lines fall back)`);
      }
    }
    const own = expressionIds.filter((x) => x.startsWith('x_'));
    if (own.length) notes.push(`the model's own expressions (${own.join(', ')}) can be shown with a line's "expression"`);
  }
  notes.push(...warnings);
  return {
    mapping: { kind: 'livliv', emotions, motions, mouth: { ...LIVLIV_MOUTH }, notes },
    warnings,
  };
}

/** Where a PSD's imported package is kept: by the PSD's sha256 and the player version that imported it. */
export function psdCachePath(psd: string): string {
  const sha = createHash('sha256').update(readFileSync(psd)).digest('hex');
  return join(cacheDir('livliv'), `${sha}.player-${LIVLIV_PLAYER_VERSION}.livliv`);
}

/** The PSD's package: imported and packed in the page the first time (importModel + packLivLiv), then read from the
 *  cache. Every render plays the cached file, the first one included, so it draws the same as every later one. */
async function psdPackage(stage: Stage, psd: string, log: (m: string) => void): Promise<{ path: string; report: any; cached: boolean }> {
  const path = psdCachePath(psd);
  const reportPath = path.replace(/\.livliv$/, '.report.json');
  if (existsSync(path)) {
    let report: any = null;
    try { report = JSON.parse(readFileSync(reportPath, 'utf8')); } catch { /* report is optional */ }
    return { path, report, cached: true };
  }
  log(`importing ${psd} with @livliv-dev/player ${LIVLIV_PLAYER_VERSION} (once; cached at ${path})`);
  const tmp = `${path}.${process.pid}.tmp`;
  stage.setUploadSink(async (buf) => { writeFileSync(tmp, buf); });
  try {
    const report = await stage.call('importPsd', {
      url: stage.addFile('source.psd', psd), name: basename(psd, extname(psd)), uploadUrl: `${stage.base}upload?name=package`,
    });
    if (!existsSync(tmp)) throw new Error('the PSD import produced no package');
    renameSync(tmp, path);
    writeFileSync(reportPath, JSON.stringify(report, null, 1));
    return { path, report, cached: false };
  } finally {
    stage.setUploadSink(null);
    rmSync(tmp, { force: true });
  }
}

export interface LivLivLoaded {
  mapping: Mapping;
  mappingSource: 'given' | 'sidecar' | 'proposed';
  proposed: Mapping;
  info: any;
  placed: any;
  warnings: string[];
}

/** Open the LivLiv stage, load the character, settle the mapping and place it (the 'livliv' branch of loadCharacter). */
export async function loadLivLiv(
  stage: Stage, files: LivLivModelFiles,
  fr: { width: number; height: number; placement: Placement },
  o: { mapping?: string | Mapping; seed?: number; placement?: Partial<Placement> },
  log: (m: string) => void,
): Promise<LivLivLoaded> {
  const warnings: string[] = [];
  const installed = livlivInstalledVersion();
  if (installed !== LIVLIV_PLAYER_VERSION) {
    warnings.push(`@livliv-dev/player ${installed} is installed; rigcast drives ${LIVLIV_PLAYER_VERSION}, whose runtime entry is outside LivLiv's compatibility promise`);
  }
  await stage.open('livliv.html');
  await stage.init(fr.width, fr.height, o.seed ?? 7, []);
  let d: any;
  let imported: any = null;
  if (files.source === 'psd') {
    const pkg = await psdPackage(stage, files.file, log);
    imported = { package: pkg.path, cached: pkg.cached, report: pkg.report };
    d = { source: 'package', url: stage.addFile('character.livliv', pkg.path) };
  } else if (files.source === 'package') {
    d = { source: 'package', url: stage.addFile('character.livliv', files.file) };
  } else if (files.source === 'folder') {
    const base = stage.setModelRoot(files.root);
    d = { source: 'folder', url: base + relUrl(files.root, files.file) };
  } else {
    const base = stage.setModelRoot(files.root);
    d = { source: 'pngtuber', pictures: Object.fromEntries(Object.entries(files.pictures || {}).map(([k, p]) => [k, base + relUrl(files.root, p)])) };
  }
  // a mapping made for another backend (a Spine or Live2D sidecar, or one passed by mistake) would silently drop the
  // emotions and the lip sync here: it is set aside, with a warning naming it
  const fits = (m: Mapping | null, what: string): Mapping | null => {
    if (m?.kind && m.kind !== 'livliv') { warnings.push(`${what} is a ${m.kind} mapping, not a livliv one: ignored, the proposed mapping is used`); return null; }
    return m;
  };
  const given = fits(loadMapping(o.mapping ?? null, undefined), 'the given mapping');
  const side = given ? null : fits(loadMapping(null, files.mappingPath), files.mappingPath);
  const info = await stage.call('load', d);
  warnings.push(...(info.warnings || []));
  delete info.warnings;
  info.source = files.source;
  info.coreVersion = `livliv-player ${LIVLIV_PLAYER_VERSION}`;
  info.motions = Object.fromEntries(LIVLIV_ACTIONS.filter((a) => a !== 'shy' || files.source !== 'pngtuber').map((a) => [a, 1]));
  if (imported) info.imported = imported;
  const prop = proposeLivLivMapping(info.expressions.map((e: any) => e.id), files.source, info.mouthHiddenBy);
  const mapping: Mapping = given || side || prop.mapping;
  if (!given && !side) warnings.push(...prop.warnings);
  const prep = await stage.call('prepare', { mouth: mapping.mouth, frame: mapping.frame });
  if (!prep.bounds) throw new Error('could not measure the character (nothing visible at rest?)');
  info.bounds = prep.bounds;
  warnings.push(...(prep.warnings || []));
  if (mapping.crop && fr.placement.crop < 1 && o.placement?.crop === undefined) fr.placement.crop = mapping.crop;
  const placed = await stage.call('place', { ...fr.placement, bounds: prep.bounds });
  return {
    mapping, mappingSource: given ? 'given' : side ? 'sidecar' : 'proposed', proposed: prop.mapping, info, placed,
    warnings: warnings.filter((w, i, a) => a.indexOf(w) === i),
  };
}

// ---------------------------------------------------------------- the all-MIT Kyu PSD

interface PsdLayer { name: string; left: number; top: number; width: number; height: number; rgba: Uint8Array; hidden?: boolean }

/** One row of one channel in PackBits, the PSD's RLE: runs of 3 or more equal bytes as (257 - n, byte), the rest as
 *  literals (n - 1, bytes), at most 128 bytes a packet. Returns the offset after what it wrote. */
function packBits(row: Uint8Array, out: Uint8Array, o: number): number {
  const n = row.length;
  let i = 0;
  while (i < n) {
    let r = 1;
    while (i + r < n && r < 128 && row[i + r] === row[i]) r++;
    if (r >= 3) { out[o++] = 257 - r; out[o++] = row[i]; i += r; continue; }
    const s = i;
    while (i < n && i - s < 128 && !(i + 2 < n && row[i] === row[i + 1] && row[i] === row[i + 2])) i++;
    out[o++] = i - s - 1;
    out.set(row.subarray(s, i), o);
    o += i - s;
  }
  return o;
}

/** RLE data of channels `chans` (indices into RGBA) of a w x h picture: the row byte counts of every channel first, then
 *  the rows. A layer channel is one call with one channel; the merged image is one call with all four. */
function rleChannels(rgba: Uint8Array, w: number, h: number, chans: number[], withCompression = true): Buffer {
  const counts = Buffer.alloc(chans.length * h * 2);
  const body = Buffer.alloc(chans.length * h * (w + Math.ceil(w / 128)));
  const row = new Uint8Array(w);
  let o = 0;
  chans.forEach((c, k) => {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) row[x] = rgba[(y * w + x) * 4 + c];
      const start = o;
      o = packBits(row, body, o);
      counts.writeUInt16BE(o - start, (k * h + y) * 2);
    }
  });
  const head = Buffer.alloc(withCompression ? 2 : 0);
  if (withCompression) head.writeUInt16BE(1, 0);
  return Buffer.concat([head, counts, body.subarray(0, o)]);
}

/** A layered 8-bit RGB PSD (version 1): one raster layer per part, bottom first, every channel RLE-compressed (the
 *  compression layered-PSD readers, LivLiv's importer included, all read), and the merged picture of the shown layers. */
function writeLayeredPsd(width: number, height: number, layers: PsdLayer[]): Buffer {
  const be32 = (v: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0); return b; };
  const records: Buffer[] = [];
  const data: Buffer[] = [];
  for (const L of layers) {
    const chans = ([[-1, 3], [0, 0], [1, 1], [2, 2]] as const).map(([id, c]) => ({ id, buf: rleChannels(L.rgba, L.width, L.height, [c]) }));
    const name = Buffer.from(L.name.slice(0, 255), 'latin1');
    const pascal = Buffer.alloc(Math.ceil((name.length + 1) / 4) * 4);
    pascal[0] = name.length;
    name.copy(pascal, 1);
    const extra = Buffer.concat([be32(0), be32(0), pascal]); // no mask, no blending ranges, the name
    const rec = Buffer.alloc(18 + 6 * chans.length + 16);
    rec.writeInt32BE(L.top, 0); rec.writeInt32BE(L.left, 4); rec.writeInt32BE(L.top + L.height, 8); rec.writeInt32BE(L.left + L.width, 12);
    rec.writeUInt16BE(chans.length, 16);
    chans.forEach((ch, k) => { rec.writeInt16BE(ch.id, 18 + k * 6); rec.writeUInt32BE(ch.buf.length, 20 + k * 6); });
    let o = 18 + 6 * chans.length;
    rec.write('8BIMnorm', o, 'latin1'); o += 8;
    rec[o++] = 255; rec[o++] = 0; rec[o++] = L.hidden ? 2 : 0; rec[o++] = 0;
    rec.writeUInt32BE(extra.length, o);
    records.push(rec, extra);
    data.push(...chans.map((c) => c.buf));
  }
  // the merged picture: the shown layers over each other (straight alpha in, straight alpha out)
  const acc = new Float32Array(width * height * 4); // premultiplied
  for (const L of layers) {
    if (L.hidden) continue;
    for (let y = 0; y < L.height; y++) {
      const ty = L.top + y;
      if (ty < 0 || ty >= height) continue;
      for (let x = 0; x < L.width; x++) {
        const tx = L.left + x;
        if (tx < 0 || tx >= width) continue;
        const s = (y * L.width + x) * 4, d = (ty * width + tx) * 4;
        const a = L.rgba[s + 3] / 255;
        if (!a) continue;
        for (let c = 0; c < 3; c++) acc[d + c] = L.rgba[s + c] * a + acc[d + c] * (1 - a);
        acc[d + 3] = a + acc[d + 3] * (1 - a);
      }
    }
  }
  const merged = new Uint8Array(width * height * 4);
  for (let i = 0; i < merged.length; i += 4) {
    const a = acc[i + 3];
    if (!a) continue;
    for (let c = 0; c < 3; c++) merged[i + c] = Math.min(255, Math.round(acc[i + c] / a));
    merged[i + 3] = Math.round(a * 255);
  }
  const count = Buffer.alloc(2);
  count.writeInt16BE(-layers.length, 0); // negative: the merged picture's first extra channel is its transparency
  let info = Buffer.concat([count, ...records, ...data]);
  if (info.length % 2) info = Buffer.concat([info, Buffer.alloc(1)]);
  const layerAndMask = Buffer.concat([be32(info.length), info, be32(0)]); // layer info, then no global mask
  const header = Buffer.alloc(26);
  header.write('8BPS', 0, 'latin1');
  header.writeUInt16BE(1, 4);        // version 1 (PSD, not PSB)
  header.writeUInt16BE(4, 12);       // R, G, B + the merged transparency
  header.writeUInt32BE(height, 14);
  header.writeUInt32BE(width, 18);
  header.writeUInt16BE(8, 22);       // bits per channel
  header.writeUInt16BE(3, 24);       // RGB
  return Buffer.concat([
    header, be32(0), be32(0),        // no colour-mode data, no image resources
    be32(layerAndMask.length), layerAndMask,
    rleChannels(merged, width, height, [0, 1, 2, 3]),
  ]);
}

/** The layers of the Kyu PSD, bottom first: [layer name, Spine slot, attachment, hidden]. Named as artists name PSD
 *  layers for 2D rigging; the alternate states (closed and smiling eyes, the mouth shapes, the blush) are hidden layers,
 *  as in a hand-made PSD. */
const KYU_PSD_LAYERS: [string, string, string, boolean?][] = [
  ['back_hair', 'hair_back', 'hair_back'], ['leg_l', 'leg_l', 'leg'], ['leg_r', 'leg_r', 'leg'], ['body', 'torso', 'torso'],
  ['arm_l', 'arm_l', 'arm'], ['arm_r', 'arm_r', 'arm'], ['face', 'face', 'face'], ['blush', 'blush', 'blush', true],
  ['eye_l', 'eye_l', 'eye_open'], ['eye_r', 'eye_r', 'eye_open'],
  ['eye_l_closed', 'eye_l', 'eye_closed', true], ['eye_r_closed', 'eye_r', 'eye_closed', true],
  ['eye_l_smile', 'eye_l', 'eye_happy', true], ['eye_r_smile', 'eye_r', 'eye_happy', true],
  ['mouth_closed', 'mouth', 'mouth_closed'], ['mouth_half', 'mouth', 'mouth_half', true], ['mouth_open', 'mouth', 'mouth_a', true],
  ['mouth_round', 'mouth', 'mouth_o', true], ['mouth_wide', 'mouth', 'mouth_i', true], ['mouth_smile', 'mouth', 'mouth_smile', true],
  ['front_hair', 'hair_front', 'hair_front'], ['brow_l', 'brow_l', 'brow'], ['brow_r', 'brow_r', 'brow'], ['ahoge', 'ahoge', 'ahoge'],
  ['hairpin_lamp', 'lamp', 'lamp_on'], ['headwear_headset', 'headset', 'headset'],
];

/**
 * Writes a layered PSD of Kyu, rigcast's own MIT mascot, from the Kyu sample rig in `kyuDir` (kyu.json, kyu.atlas and
 * kyu.png, as make_sample_rig writes them): every part cut from the atlas and put where the rig's setup pose puts it,
 * one layer each. Only Node and ffmpeg (to read kyu.png) are used: no Spine runtime, no browser, no PSD library. The
 * PSD plays through @livliv-dev/player like any artist's PSD (imported once into a cached package).
 */
export async function makeKyuPsd(kyuDir: string, out = join(kyuDir, 'psd', 'kyu.psd')): Promise<{ psd: string; size: [number, number]; layers: number; bytes: number; license: string }> {
  const skel = JSON.parse(readFileSync(join(kyuDir, 'kyu.json'), 'utf8'));
  if (skel?.skeleton?.hash !== 'rigcast-kyu-1') throw new Error(`${join(kyuDir, 'kyu.json')} is not the Kyu sample rig (make_sample_rig writes it)`);
  // atlas: region name -> bounds (Kyu's atlas has one page and no rotated or trimmed regions)
  const regions: Record<string, { x: number; y: number; w: number; h: number }> = {};
  let page: string | null = null, cur: string | null = null, pw = 0, ph = 0;
  for (const line of readFileSync(join(kyuDir, 'kyu.atlas'), 'utf8').split('\n')) {
    if (!line.trim()) continue;
    if (!/^\s/.test(line) && !line.includes(':')) { cur = line.trim(); page ??= cur; continue; }
    const m = /^\s*(\w+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const v = m[2].split(',').map(Number);
    if (m[1] === 'rotate' && m[2].trim() !== 'false') throw new Error(`atlas region ${cur} is rotated`);
    if (m[1] === 'size' && cur === page) [pw, ph] = v;
    if (m[1] === 'bounds' && cur !== page && cur) regions[cur] = { x: v[0], y: v[1], w: v[2], h: v[3] };
  }
  if (!page || !pw || !ph) throw new Error('could not read kyu.atlas');
  const { stdout: atlas } = await run(FFMPEG, ['-v', 'error', '-i', join(kyuDir, page), '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']);
  if (atlas.length !== pw * ph * 4) throw new Error(`${page} is not ${pw}x${ph}`);
  // bone world positions: Kyu's setup pose only translates
  const bones: Record<string, { x: number; y: number }> = {};
  for (const b of skel.bones) {
    if (b.rotation || (b.scaleX ?? 1) !== 1 || (b.scaleY ?? 1) !== 1) throw new Error(`bone ${b.name} rotates or scales in the setup pose`);
    const p = b.parent ? bones[b.parent] : { x: 0, y: 0 };
    bones[b.name] = { x: p.x + (b.x || 0), y: p.y + (b.y || 0) };
  }
  const S = 2; // atlas pixels per skeleton unit
  const sk = skel.skeleton;
  const W = Math.round(sk.width * S), H = Math.round(sk.height * S);
  const atts = skel.skins[0].attachments;
  const slotBone = Object.fromEntries(skel.slots.map((s: any) => [s.name, s.bone]));
  const layers: PsdLayer[] = KYU_PSD_LAYERS.map(([name, slot, attachment, hidden]) => {
    const a = atts[slot]?.[attachment], r = regions[attachment];
    if (!a || !r) throw new Error(`Kyu has no attachment ${slot}/${attachment}`);
    const bone = bones[slotBone[slot]];
    const flip = (a.scaleX ?? 1) < 0;
    const cx = (bone.x + (a.x || 0) - sk.x) * S, cy = (sk.y + sk.height - bone.y - (a.y || 0)) * S;
    const rgba = new Uint8Array(r.w * r.h * 4);
    for (let y = 0; y < r.h; y++) {
      for (let x = 0; x < r.w; x++) {
        const si = ((r.y + y) * pw + r.x + (flip ? r.w - 1 - x : x)) * 4, di = (y * r.w + x) * 4;
        const al = atlas[si + 3];
        rgba[di + 3] = al; // the atlas is premultiplied; a PSD layer is straight alpha
        for (let c = 0; c < 3; c++) rgba[di + c] = al ? Math.min(255, Math.round((atlas[si + c] * 255) / al)) : 0;
      }
    }
    return { name, left: Math.round(cx - r.w / 2), top: Math.round(cy - r.h / 2), width: r.w, height: r.h, rgba, hidden: !!hidden };
  });
  const buf = writeLayeredPsd(W, H, layers);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, buf);
  const license = join(dirname(out), 'LICENSE-kyu.txt');
  if (!existsSync(license)) {
    writeFileSync(license, 'Kyu (큐) layered PSD — made by rigcast-mcp from its own Kyu sample rig (page/mascot.js), no third-party art.\n'
      + 'MIT License, Copyright (c) 2026 Kwanghee Choi. Use, modify and redistribute freely.\n');
  }
  return { psd: out, size: [W, H], layers: layers.length, bytes: buf.length, license };
}

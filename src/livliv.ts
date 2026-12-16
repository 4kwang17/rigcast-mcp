// Characters played by @livliv-dev/player 0.7.2 (Apache-2.0): .livliv packages and their folders, layered PSDs and
// PNGTuber sets. Node's half: the mapping proposal, the PSD import cache, and loading the character into
// page/livliv-stage.js. No Spine or Live2D code is involved on this path.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import type { Stage } from './browser.js';
import type { Emotion } from './emotion.js';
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
 *  warning naming that id (the line then falls back as emotionAction does: surprised -> happy, angry -> sad, ...). */
export function proposeLivLivMapping(expressionIds: string[], source: LivLivSource = 'package'): { mapping: Mapping; warnings: string[] } {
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
    for (const [emo, ids] of Object.entries(LIVLIV_EXPRESSIONS) as [Emotion, readonly string[]][]) {
      const id = ids.find((x) => have.has(x));
      if (id) {
        emotions[emo] = { expression: id };
        if (id !== ids[0]) notes.push(`"${emo}" uses "${id}": this model has no "${ids[0]}" expression`);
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
  const given = loadMapping(o.mapping ?? null, undefined);
  const side = given ? null : loadMapping(null, files.mappingPath);
  const info = await stage.call('load', d);
  warnings.push(...(info.warnings || []));
  delete info.warnings;
  info.source = files.source;
  info.coreVersion = `livliv-player ${LIVLIV_PLAYER_VERSION}`;
  info.motions = Object.fromEntries(LIVLIV_ACTIONS.filter((a) => a !== 'shy' || files.source !== 'pngtuber').map((a) => [a, 1]));
  if (imported) info.imported = imported;
  const prop = proposeLivLivMapping(info.expressions.map((e: any) => e.id), files.source);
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

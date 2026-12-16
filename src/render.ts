import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Stage } from './browser.js';
import { startEncoder, orderedSink, run, FFMPEG } from './encode.js';
import { live2dCatalog, relUrl, resolveCharacter, type CharacterFiles, type ModelKind } from './model.js';
import { cubismCorePath, live2dPluginPath, spineRuntimePath, spineRuntimeKey, CUBISM_LICENSE_URL } from './runtimes.js';
import { emotionAction, loadMapping, proposeLive2DMapping, proposeSpineMapping, type Action, type Mapping } from './mapping.js';
import { resolveFrame, type Placement } from './presets.js';
import { timeScript, type ScriptInput, type TimedScript } from './script.js';
import { emptyTrack, mouthFromPcm, mouthFromText, place, type MouthTrack, type Vowel, VOWEL_FORM } from './lipsync.js';
import { mix, SR, writeWav } from './audio.js';
import { loadLivLiv } from './livliv.js';
import { defaultOutDir } from './paths.js';
import type { Emotion } from './emotion.js';

export type Format = 'webm' | 'mov' | 'png' | 'preview';

export interface FrameOptions {
  model: string;
  atlas?: string;
  mapping?: string | Mapping;
  preset?: string;
  width?: number;
  height?: number;
  placement?: Partial<Placement>;
  seed?: number;
}

interface Loaded {
  stage: Stage;
  files: CharacterFiles;
  mapping: Mapping;
  mappingSource: 'given' | 'sidecar' | 'proposed';
  proposed: Mapping;
  info: any;
  width: number;
  height: number;
  placed: any;
  warnings: string[];
}

const log = (m: string) => process.stderr.write(`[rigcast] ${m}\n`);

/** Open a stage, load the model, settle the mapping and place the character. Caller must close loaded.stage. */
export async function loadCharacter(o: FrameOptions): Promise<Loaded> {
  const files = resolveCharacter(o.model, o.atlas);
  const fr = resolveFrame(o.preset, o.width, o.height, o.placement);
  const warnings: string[] = [];
  const stage = new Stage(log);
  try {
    if (files.kind === 'livliv') {
      const L = await loadLivLiv(stage, files, fr, o, log);
      return { stage, files, ...L, width: fr.width, height: fr.height };
    }
    await stage.open();
    const scripts: string[] = [];
    if (files.kind === 'spine') {
      spineRuntimeKey(files.version);
      scripts.push(stage.addFile('spine-webgl.js', await spineRuntimePath(files.version, log)));
    } else {
      const core = cubismCorePath();
      if (!core) {
        throw new Error('Live2D models need Live2D Cubism Core, which is proprietary and is not shipped with rigcast. '
          + `Read ${CUBISM_LICENSE_URL} and, if you agree, run in a terminal: `
          + 'npx -y github:4kwang17/rigcast-mcp fetch live2d-core --accept-live2d-license '
          + '(or point RIGCAST_CUBISM_CORE at your own live2dcubismcore.min.js).');
      }
      scripts.push(stage.addFile('live2dcubismcore.min.js', core), stage.addFile('cubism4.min.js', live2dPluginPath()));
    }
    await stage.init(fr.width, fr.height, o.seed ?? 7, scripts);
    const base = stage.setModelRoot(files.root);
    const given = loadMapping(o.mapping ?? null, undefined);
    const side = given ? null : loadMapping(null, files.mappingPath);
    const pre = given || side;
    let info: any;
    if (files.kind === 'spine') {
      info = await stage.call('load', {
        kind: 'spine', base, skeleton: relUrl(files.root, files.skeleton), atlas: relUrl(files.root, files.atlas), binary: files.binary,
        pma: pre?.pma, skin: pre?.skin, scale: pre?.scale, defaultMix: pre?.defaultMix,
      });
    } else {
      info = await stage.call('load', { kind: 'live2d', model: base + relUrl(files.root, files.model3) });
      const cat = live2dCatalog(files);
      info.expressions = cat.expressions.map((e) => ({ name: e.name, file: e.file }));
      info.motions = Object.fromEntries(Object.entries(cat.motions).map(([g, l]) => [g, l.length]));
      info.catalog = cat;
    }
    const proposed = files.kind === 'spine'
      ? proposeSpineMapping(info)
      : proposeLive2DMapping(info.catalog, info.parameters.map((p: any) => p.id));
    if (files.kind === 'live2d') delete info.catalog;
    const mapping: Mapping = pre || proposed;
    const prep = await stage.call('prepare', { idle: mapping.idle, mouth: mapping.mouth, hideSlots: mapping.hideSlots, frame: mapping.frame });
    if (!prep.bounds) throw new Error('could not measure the character (nothing visible in the idle pose?)');
    info.bounds = prep.bounds;
    warnings.push(...(prep.warnings || []));
    if (mapping.crop && fr.placement.crop < 1 && o.placement?.crop === undefined) fr.placement.crop = mapping.crop;
    const placed = await stage.call('place', { ...fr.placement, bounds: prep.bounds });
    return { stage, files, mapping, mappingSource: given ? 'given' : side ? 'sidecar' : 'proposed', proposed, info, width: fr.width, height: fr.height, placed, warnings };
  } catch (e) {
    await stage.close();
    throw e;
  }
}

// ---------------------------------------------------------------- timeline

export interface Cue { frame: number; type: 'anim' | 'clear' | 'expression' | 'motion'; [k: string]: unknown }

function mulberry32(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function actionCues(kind: ModelKind, a: Action | null, frame: number, intensity: number, layer: 'emotion' | 'motion'): Cue[] {
  const out: Cue[] = [];
  if (kind === 'spine') {
    if (!a || !a.animation) {
      if (layer === 'emotion') out.push({ frame, type: 'clear', track: a?.track ?? 1, mix: 0.3 });
      return out;
    }
    const motion = layer === 'motion';
    out.push({
      frame, type: 'anim', track: a.track ?? (motion ? 2 : 1), name: a.animation, loop: a.loop ?? !motion, mix: a.mix ?? (motion ? 0.2 : 0.25),
      alpha: (a.alpha ?? 1) * (motion ? 1 : 0.7 + 0.3 * intensity), thenEmpty: motion && !(a.loop ?? false),
    });
    return out;
  }
  if (layer === 'emotion' || a?.expression !== undefined) out.push({ frame, type: 'expression', name: a?.expression ?? null });
  if (a?.motion) out.push({ frame, type: 'motion', group: a.motion.group, index: a.motion.index ?? 0 });
  return out;
}

/** Resolve a script line's motion request to an action. */
function motionAction(kind: ModelKind, map: Mapping, info: any, name: string): Action | null {
  if (map.motions?.[name]) return map.motions[name];
  if (kind === 'spine') {
    if (info.animations?.some((a: any) => a.name === name)) return { animation: name, track: 2, loop: false };
    return null;
  }
  const [g, i] = name.split(':');
  if (info.motions?.[g] !== undefined) return { motion: { group: g, index: i ? Number(i) : 0 } };
  return null;
}

export interface Timeline {
  frames: number;
  cues: Cue[];
  mouth: MouthTrack;
  lines: { index: number; text: string; start: number; end: number; emotion: Emotion; intensity: number; source: string; lang: string; action: string; motion?: string; timing: string; reasons: string[] }[];
  warnings: string[];
}

export function buildTimeline(ts: TimedScript, kind: ModelKind, map: Mapping, info: any, fps: number, opts: { seed?: number; mouthGain?: number; lipLeadMs?: number } = {}): Timeline {
  const frames = Math.max(1, Math.round(ts.duration * fps));
  const F = (t: number) => Math.max(0, Math.min(frames - 1, Math.round(t * fps)));
  const cues: Cue[] = [];
  const warnings: string[] = [];
  if (kind === 'spine' && map.idle) cues.push({ frame: 0, type: 'anim', track: 0, name: map.idle, loop: true, mix: 0 });
  let current: Emotion = 'neutral';
  const lines: Timeline['lines'] = [];
  ts.lines.forEach((l, i) => {
    let emo = l.emo.emotion;
    let actionLabel = 'neutral';
    const at = F(Math.max(0, l.start - 0.15));
    if (l.expression) {
      const a: Action = kind === 'spine' ? { animation: l.expression, track: 1, loop: true } : { expression: l.expression };
      cues.push(...actionCues(kind, a, at, l.emo.intensity, 'emotion'));
      actionLabel = `expression ${l.expression}`;
      current = '__raw__' as Emotion;
    } else {
      const { action, used } = emotionAction(map, emo);
      if (used !== emo) warnings.push(`line ${i + 1}: no mapping for "${emo}", using "${used}"`);
      if (used !== current) cues.push(...actionCues(kind, action, at, l.emo.intensity, 'emotion'));
      current = used;
      actionLabel = action ? (action.animation || (action.expression ? `expression ${action.expression}` : 'reset')) + (action.motion ? ` + motion ${action.motion.group}` : '') : 'neutral';
    }
    if (l.motion) {
      const a = motionAction(kind, map, info, l.motion);
      if (a) cues.push(...actionCues(kind, a, F(l.start), 1, 'motion'));
      else warnings.push(`line ${i + 1}: motion "${l.motion}" not found in mapping or model`);
    }
    const next = ts.lines[i + 1];
    if (next && next.start - l.end > 2.5 && current !== 'neutral') {
      const { action } = emotionAction(map, 'neutral');
      cues.push(...actionCues(kind, action, F(l.end + 1.2), 0.5, 'emotion'));
      current = 'neutral';
    }
    lines.push({ index: i, text: l.text, start: l.start, end: l.end, emotion: emo, intensity: l.emo.intensity, source: l.emo.source, lang: l.emo.lang, action: actionLabel, motion: l.motion, timing: l.timing, reasons: l.emo.reasons.slice(0, 6) });
  });
  if (kind === 'spine' && map.blink?.animation) {
    const rnd = mulberry32((opts.seed ?? 7) * 7919 + 13);
    const [lo, hi] = map.blink.interval || [2.5, 5.5];
    for (let t = 0.8 + rnd() * 1.5; t < ts.duration; t += lo + rnd() * (hi - lo)) {
      cues.push({ frame: F(t), type: 'anim', track: map.blink.track ?? 3, name: map.blink.animation, loop: false, mix: 0, thenEmpty: true });
    }
  }
  // mouth
  const mouth = emptyTrack(frames);
  const gain = opts.mouthGain ?? 1;
  if (map.mouth) {
    if (ts.globalAudio) place(mouth, mouthFromPcm(ts.globalAudio.pcm, { fps, sr: SR, leadMs: opts.lipLeadMs, text: ts.lines.map((l) => l.text).join(' '), lang: ts.lines[0]?.emo.lang }), 0, gain);
    for (const l of ts.lines) {
      if (l.pcm) place(mouth, mouthFromPcm(l.pcm, { fps, sr: SR, leadMs: opts.lipLeadMs, text: l.text, lang: l.emo.lang }), F(l.start), gain);
      else if (!ts.globalAudio) place(mouth, mouthFromText(l.text, l.emo.lang, l.end - l.start, fps), F(l.start), gain);
    }
  } else warnings.push('mapping has no mouth control: no lip sync');
  cues.sort((a, b) => a.frame - b.frame);
  return { frames, cues, mouth, lines, warnings };
}

// ---------------------------------------------------------------- clip

export interface ClipOptions extends FrameOptions {
  script: ScriptInput;
  fps?: number;
  formats?: Format[];
  background?: string;
  outDir?: string;
  name?: string;
  mouthGain?: number;
  lipLeadMs?: number;
  duration?: number;
  baseDir?: string;
}

function safeName(s: string): string {
  return s.replace(/[^\w\-.가-힣ぁ-んァ-ン一-龥]+/g, '_').slice(0, 80) || 'clip';
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export async function renderClip(o: ClipOptions, hooks: { onProgress?: (p: { stage: string; done: number; total: number; outputs?: Record<string, string> }) => void } = {}) {
  const t0 = Date.now();
  const fps = o.fps ?? 30;
  if (fps < 1 || fps > 60) throw new Error('fps must be 1..60');
  const formats = (o.formats?.length ? o.formats : ['webm', 'preview']) as Format[];
  const ts = await timeScript(o.script, o.baseDir);
  if (o.duration) ts.duration = o.duration;
  if (ts.duration > 300) throw new Error(`clip would be ${ts.duration.toFixed(1)} s; the limit is 300 s`);
  const outDir = resolve(o.outDir || defaultOutDir());
  mkdirSync(outDir, { recursive: true });
  const name = safeName(o.name || `rigcast-${stamp()}`);
  // output paths are known before Chrome starts, so a caller polling a long render can show them
  const clips = ts.lines.filter((l) => l.pcm).map((l) => ({ pcm: l.pcm!, start: l.start }));
  if (ts.globalAudio) clips.unshift({ pcm: ts.globalAudio.pcm, start: 0 });
  const audio: string | null = clips.length ? join(outDir, `${name}.wav`) : null;
  const outputs: Record<string, string> = {};
  if (formats.includes('webm')) outputs.webm = join(outDir, `${name}.webm`);
  if (formats.includes('mov')) outputs.mov = join(outDir, `${name}.mov`);
  if (formats.includes('png')) outputs.pngDir = join(outDir, `${name}_frames`);
  if (formats.includes('preview')) outputs.preview = join(outDir, `${name}.preview.mp4`);
  const timelinePath = join(outDir, `${name}.timeline.json`);
  const planned = { ...(outputs.webm && { webm: outputs.webm }), ...(outputs.mov && { mov: outputs.mov }), ...(outputs.pngDir && { png_dir: outputs.pngDir }), ...(outputs.preview && { preview: outputs.preview }), ...(audio && { audio }), timeline: timelinePath };
  // the MP4 preview has no alpha: "transparent" shows the checkerboard there (webm / mov / png stay transparent)
  const background = o.background === 'transparent' ? 'checker' : o.background;
  const bgWarning = o.background === 'transparent' && outputs.preview ? ['background "transparent": the MP4 preview has no alpha, so it shows a checkerboard; webm / mov / png are transparent'] : [];
  const total = Math.max(1, Math.round(ts.duration * fps));
  const progress = hooks.onProgress ?? (() => {});
  progress({ stage: 'loading', done: 0, total, outputs: planned });
  log(`starting headless Chrome for ${name}`);
  const L = await loadCharacter(o);
  let enc: ReturnType<typeof startEncoder> | null = null;
  try {
    const tl = buildTimeline(ts, L.files.kind, L.mapping, L.info, fps, { seed: o.seed, mouthGain: o.mouthGain, lipLeadMs: o.lipLeadMs });
    if (audio) writeWav(audio, mix(clips, tl.frames / fps));
    if (outputs.pngDir && existsSync(outputs.pngDir)) rmSync(outputs.pngDir, { recursive: true });
    // progress counts frames ffmpeg has encoded; frames handed to its pipe can run well ahead of the VP9 encoder
    let written = 0, encoded = 0;
    const report = () => progress({ stage: written < tl.frames ? 'rendering' : 'encoding', done: Math.min(written, encoded), total: tl.frames });
    enc = startEncoder({ width: L.width, height: L.height, fps, frames: tl.frames, outputs, audio, background, onEncoded: (n) => { encoded = n; report(); } });
    const write = enc.write;
    const sink = orderedSink(0, async (buf) => { await write(buf); written++; report(); });
    L.stage.setSink((buf, i) => sink.push(buf, i));
    progress({ stage: 'rendering', done: 0, total: tl.frames });
    let stats: any;
    try {
      stats = await L.stage.call('run', {
        fps, frames: tl.frames, capture: 'all', cues: tl.cues,
        mouth: { open: Array.from(tl.mouth.open, (v) => +v.toFixed(3)), form: Array.from(tl.mouth.form, (v) => +v.toFixed(3)), vowel: tl.mouth.vowel },
        postUrl: `${L.stage.base}frame?s=1`,
      });
    } catch (e) {
      throw enc.error ?? e; // the page only sees "frame sink refused"; ffmpeg's own error says why
    }
    await enc.end();
    const timeline = {
      fps, frames: tl.frames, duration: +(tl.frames / fps).toFixed(3), width: L.width, height: L.height,
      lines: tl.lines, cues: tl.cues,
    };
    writeFileSync(timelinePath, JSON.stringify(timeline, null, 1));
    return {
      outputs: planned,
      model: { kind: L.files.kind, version: L.files.kind === 'spine' ? L.files.version : L.info.coreVersion, mapping: L.mappingSource },
      fps, frames: sink.written, duration: timeline.duration, size: [L.width, L.height],
      placement: L.placed, lines: tl.lines,
      render_seconds: +((Date.now() - t0) / 1000).toFixed(1), gpu: L.stage.gpu,
      warnings: [...ts.warnings, ...L.warnings, ...tl.warnings, ...(stats.warnings || []), ...bgWarning].filter((w, i, a) => a.indexOf(w) === i),
    };
  } catch (e) {
    enc?.abort();
    throw e;
  } finally {
    await L.stage.close();
  }
}

// ---------------------------------------------------------------- still

export interface StillOptions extends FrameOptions {
  emotion?: Emotion;
  motion?: string;
  expression?: string;
  time?: number;
  mouthOpen?: number;
  vowel?: Vowel;
  background?: string;  // 'checker' | 'transparent' | '#rrggbb' | image path
  outDir?: string;
  name?: string;
  thumbHeight?: number;
}

export async function renderStillWith(L: Loaded, o: StillOptions, outDir: string, name: string) {
  const fps = 30;
  const time = Math.max(0, Math.min(30, o.time ?? 0.8));
  const frames = Math.round(time * fps) + 1;
  const ts: TimedScript = {
    lines: [{ index: 0, text: '', start: 0, end: time, timing: 'given', emotion: o.emotion, expression: o.expression, motion: o.motion,
      emo: { emotion: o.emotion || 'neutral', intensity: 0.9, lang: 'en', source: 'caller', reasons: [], scores: {} } }],
    duration: frames / fps, warnings: [],
  };
  const tl = buildTimeline(ts, L.files.kind, { ...L.mapping, mouth: undefined, blink: undefined }, L.info, fps, { seed: o.seed });
  const open = new Array(frames).fill(o.mouthOpen ?? 0);
  const v = o.vowel ?? null;
  const png = join(outDir, `${name}.png`);
  const bg = o.background ?? 'checker';
  const outputs: Record<string, string> = { png };
  const preview = bg === 'transparent' ? null : join(outDir, `${name}.preview.png`);
  if (preview) outputs.preview = preview;
  const enc = startEncoder({ width: L.width, height: L.height, fps, frames: 1, outputs, background: bg, still: true });
  L.stage.setSink(async (buf) => enc.write(buf)); // a still has exactly one captured frame
  const stats = await L.stage.call('run', {
    fps, frames, capture: 'last', cues: tl.cues.map((c) => (c.type === 'anim' ? { ...c, mix: 0 } : c)),
    mouth: { open, form: new Array(frames).fill(v ? VOWEL_FORM[v] : 0), vowel: new Array(frames).fill(v) }, postUrl: `${L.stage.base}frame?s=1`,
  });
  await enc.end();
  // small copy for the MCP image content
  const thumb = join(outDir, `${name}.thumb.png`);
  const th = o.thumbHeight ?? 640;
  await run(FFMPEG, ['-v', 'error', '-y', '-i', preview || png, '-vf', `scale=-2:${Math.min(th, L.height)}:flags=lanczos`, thumb]);
  return { png, preview, thumb, warnings: [...tl.warnings.filter((w) => !w.includes('lip sync')), ...(stats.warnings || [])] };
}

export async function renderStill(o: StillOptions) {
  const outDir = resolve(o.outDir || defaultOutDir());
  mkdirSync(outDir, { recursive: true });
  const name = safeName(o.name || `still-${stamp()}`);
  const L = await loadCharacter(o);
  try {
    const r = await renderStillWith(L, o, outDir, name);
    return { ...r, size: [L.width, L.height], model: { kind: L.files.kind, mapping: L.mappingSource }, placement: L.placed, warnings: [...L.warnings, ...r.warnings] };
  } finally {
    await L.stage.close();
  }
}

// ---------------------------------------------------------------- inspect

export async function inspectModel(o: FrameOptions & { saveMapping?: string | boolean; thumbnail?: boolean; outDir?: string }) {
  const L = await loadCharacter({ ...o, preset: o.preset || 'wipe-tile', width: o.width ?? 540, height: o.height ?? 720 });
  try {
    let saved: string | null = null;
    if (o.saveMapping) {
      saved = typeof o.saveMapping === 'string' ? resolve(o.saveMapping) : L.files.mappingPath;
      writeFileSync(saved, JSON.stringify(L.proposed, null, 2));
    }
    let thumb: string | null = null;
    if (o.thumbnail !== false) {
      const outDir = resolve(o.outDir || defaultOutDir());
      mkdirSync(outDir, { recursive: true });
      const r = await renderStillWith(L, { model: o.model, time: 0.5, background: 'checker', thumbHeight: 480 }, outDir, `inspect-${stamp()}`);
      thumb = r.thumb;
    }
    const f = L.files;
    return {
      kind: f.kind,
      files: f.kind === 'spine' ? { skeleton: f.skeleton, atlas: f.atlas, binary: f.binary } : f.kind === 'live2d' ? { model3: f.model3 } : { [f.source]: f.file, ...(f.pictures ? { pictures: f.pictures } : {}) },
      version: f.kind === 'spine' ? f.version : undefined,
      runtime: f.kind === 'spine' ? `spine-webgl ${spineRuntimeKey(f.version)}` : f.kind === 'livliv' ? `@livliv-dev/player ${L.info.coreVersion.replace('livliv-player ', '')} (Apache-2.0)` : `pixi-live2d-display (Cubism 4 framework) + Cubism Core ${L.info.coreVersion}`,
      info: L.info,
      mapping_in_use: L.mappingSource,
      current_mapping: L.mappingSource === 'proposed' ? undefined : L.mapping,
      proposed_mapping: L.proposed,
      saved_mapping: saved,
      sidecar_path: f.mappingPath,
      thumbnail: thumb,
      warnings: L.warnings,
    };
  } finally {
    await L.stage.close();
  }
}

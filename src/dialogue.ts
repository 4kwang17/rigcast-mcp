// render_dialogue: two hosts, one script, one alpha clip.
// The script is timed once. Each host gets its own script: its lines at their absolute times plus silent
// "listener" lines that carry the rule-based reactions (reactions.ts) and its blinks. Each host is rendered by
// the existing renderClip into a PNG sequence the size of its own tile, one host after the other; one ffmpeg
// pass then lays both tiles on a transparent canvas and writes every output. render.ts is used as is.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { EMOTIONS, type Emotion, type Lang } from './emotion.js';
import { ensureFfmpeg, FFMPEG, run } from './encode.js';
import { mix, SR, writeWav } from './audio.js';
import { loadCharacter, renderClip, type Format } from './render.js';
import { timeScript, type ScriptInput, type ScriptLine, type TimedScript } from './script.js';
import { loadMapping, type Action, type Mapping } from './mapping.js';
import { resolveCharacter, type ModelKind } from './model.js';
import { backgroundPath, inputPath, outputPath } from './paths.js';
import { inputStamps, jobAnswer, startJob, type JobProgress } from './jobs.js';
import { BUILTIN_HOSTS, isBuiltinHost, resolveBuiltinHost } from './hosts.js';
import {
  blinkSchedule, dialogueSrt, listenerReactions, REACTION_RULES, seedOf, separateBlinks, spaceTurns,
  type Reaction, type ReactionSpec, type Turn,
} from './reactions.js';

// ---------------------------------------------------------------- options

export interface CastMember {
  id: string;
  name?: string;               // caption label (default id)
  model: string;               // 'builtin:kyu' | 'builtin:tally' | model path
  mapping?: string | Mapping;
  seed?: number;
  side?: 'left' | 'right';
}

export interface DialogueLine {
  speaker: string;
  text: string;
  audio?: string;
  emotion?: Emotion;
  intensity?: number;
  motion?: string;
  start?: number;
  duration?: number;
  reaction?: ReactionSpec;
}

export interface DialogueOptions {
  cast: CastMember[];
  script: { lines: DialogueLine[]; lang?: Lang | 'auto'; gap?: number; lead_in?: number; tail?: number; trim_silence?: boolean };
  layout?: LayoutName;
  width?: number;
  height?: number;
  reactions?: boolean;
  formats?: Format[];
  background?: string;
  outDir?: string;
  name?: string;
  fps?: number;
  keepLayers?: boolean;
  baseDir?: string;
}

export interface DialogueProgress { progress: number; message: string }

// ---------------------------------------------------------------- layout

export type LayoutName = 'duo-shorts' | 'duo-wide';
export interface Rect { x: number; y: number; width: number; height: number }

export const DUO_LAYOUTS: Record<LayoutName, { width: number; height: number; tile: { w: number; h: number }; marginX: number; description: string }> = {
  'duo-shorts': {
    width: 1080, height: 1920, tile: { w: 0.47, h: 0.4 }, marginX: 0.02,
    description: '9:16; the two hosts bust-up side by side along the bottom, the top 60% left free for content and captions',
  },
  'duo-wide': {
    width: 1920, height: 1080, tile: { w: 0.3, h: 0.72 }, marginX: 0.03,
    description: '16:9; one host in each bottom corner, the middle left free',
  },
};

/** How a host sits inside its own tile (render_clip placement). */
const HOST_PLACEMENT = { height: 0.97, anchorX: 'center' as const, anchorY: 'bottom' as const, marginY: 0, maxWidth: 0.96 };

/** The two tiles of a layout. Each is at most 0.48 of the canvas width, inside the canvas, and they never intersect. */
export function layoutRects(layout: LayoutName, width?: number, height?: number): { width: number; height: number; left: Rect; right: Rect } {
  const L = DUO_LAYOUTS[layout];
  if (!L) throw new Error(`unknown layout "${layout}" (have: ${Object.keys(DUO_LAYOUTS).join(', ')})`);
  const W = width ?? L.width, H = height ?? L.height;
  if (W % 2 || H % 2) throw new Error('width and height must be even numbers');
  if (W < 256 || H < 256 || W > 4096 || H > 4096) throw new Error('width/height must be between 256 and 4096');
  const even = (x: number) => 2 * Math.floor(x / 2);
  const tw = even(L.tile.w * W), th = Math.min(H, even(L.tile.h * H));
  const mx = Math.round(L.marginX * W);
  const y = H - th;
  const left: Rect = { x: mx, y, width: tw, height: th };
  const right: Rect = { x: W - mx - tw, y, width: tw, height: th };
  if (tw < 64 || th < 64) throw new Error('canvas too small for two hosts');
  return { width: W, height: H, left, right };
}

// ---------------------------------------------------------------- planning

export const BLINK_MOTION = '__rigcast_blink';

export interface PlannedHost {
  id: string;
  name: string;
  side: 'left' | 'right';
  model: string;
  kind: ModelKind;
  mapping: Mapping;              // what renderClip gets: the host's mapping, its blink turned into a cue we place
  mappingSource: 'given' | 'sidecar' | 'proposed';
  seed: number;
  rect: Rect;
  nod: string | null;
  blinks: number[];              // blink onsets (frames) after separation
  blinksMoved: { from: number; to: number }[];
  script: ScriptInput;           // absolute times, silent listener lines included
  labels: string[];              // per-host line index -> what it is, for warnings
}

export interface DialoguePlan {
  fps: number;
  frames: number;
  duration: number;
  width: number;
  height: number;
  layout: LayoutName;
  timed: TimedScript;
  turns: Turn[];
  reactions: Reaction[];
  hosts: PlannedHost[];
  warnings: string[];
}

// Paths follow render_clip's policy (paths.ts): '~' is the home folder, relative paths start at `baseDir` (default the
// server's working directory), and a missing input names every absolute path tried.
const inPath = (p: string, what: string, base: string) => inputPath(p, what, { cwd: base });

function nodMotion(map: Mapping, skeletonJson: string | null): string | null {
  const keys = Object.keys(map.motions || {});
  if (keys.includes('nod')) return 'nod';
  const k = keys.find((x) => /(^|[_\-\s.:])nod/i.test(x));
  if (k) return k;
  if (skeletonJson) {
    try {
      const anims = Object.keys(JSON.parse(readFileSync(skeletonJson, 'utf8')).animations || {});
      return anims.find((a) => /^nod$/i.test(a)) || anims.find((a) => /(^|[_\-\s.])nod/i.test(a)) || null;
    } catch { /* not JSON */ }
  }
  return null;
}

/** Time the script, settle each host's mapping, and lay out every reaction and blink. No rendering. */
export async function planDialogue(o: DialogueOptions): Promise<DialoguePlan> {
  const base = o.baseDir ?? process.cwd();
  const fps = o.fps ?? 30;
  if (fps < 1 || fps > 60) throw new Error('fps must be 1..60');
  const layout = o.layout ?? 'duo-shorts';
  const frame = layoutRects(layout, o.width, o.height);
  const warnings: string[] = [];

  // cast
  if (!Array.isArray(o.cast) || o.cast.length !== 2) throw new Error('cast needs exactly 2 hosts');
  const ids = o.cast.map((c) => c.id);
  if (ids.some((id) => !id || !id.trim())) throw new Error('every cast member needs an id');
  if (ids[0] === ids[1]) throw new Error('cast ids must differ');
  const sides: ('left' | 'right')[] = o.cast[0].side && o.cast[1].side ? [o.cast[0].side, o.cast[1].side]
    : o.cast[0].side ? [o.cast[0].side, o.cast[0].side === 'left' ? 'right' : 'left']
      : o.cast[1].side ? [o.cast[1].side === 'left' ? 'right' : 'left', o.cast[1].side] : ['left', 'right'];
  if (sides[0] === sides[1]) throw new Error('the two hosts need different sides');

  // script
  const lines = o.script?.lines || [];
  if (!lines.length) throw new Error('script has no lines');
  lines.forEach((l, i) => { if (!ids.includes(l.speaker)) throw new Error(`line ${i + 1}: speaker "${l.speaker}" is not in the cast (${ids.join(', ')})`); });
  const ts = await timeScript({
    lines: lines.map((l, i) => ({
      text: l.text, audio: l.audio ? inPath(l.audio, `line ${i + 1} audio`, base) : undefined, emotion: l.emotion, intensity: l.intensity,
      motion: l.motion, start: l.start, duration: l.duration,
    })),
    lang: o.script.lang, gap: o.script.gap, lead_in: o.script.lead_in, tail: o.script.tail, trim_silence: o.script.trim_silence,
  }, base);
  warnings.push(...ts.warnings);
  // at least one quiet frame at every change of speaker (otherwise the last frame of one mouth lands on the next line)
  const spaced = spaceTurns(ts.lines.map((l, i) => ({
    speaker: lines[i].speaker, start: l.start, end: l.end, explicit: lines[i].start !== undefined,
    frames: l.pcm ? Math.ceil((l.pcm.length / SR) * fps) : Math.max(1, Math.ceil((l.end - l.start) * fps)),
  })), fps);
  spaced.forEach((x, i) => { ts.lines[i].start = x.start; ts.lines[i].end = x.end; });
  warnings.push(...(spaced.warnings || []));
  ts.duration = +(Math.max(...ts.lines.map((l) => l.end)) + (o.script.tail ?? 0.6)).toFixed(3);
  if (ts.duration > 300) throw new Error(`dialogue would be ${ts.duration.toFixed(1)} s; the limit is 300 s`);
  const frames = Math.max(1, Math.round(ts.duration * fps));
  const duration = frames / fps;
  const F = (t: number) => Math.max(0, Math.min(frames - 1, Math.round(t * fps)));
  const turns: Turn[] = ts.lines.map((l, i) => ({
    index: i, speaker: lines[i].speaker, text: l.text, lang: l.emo.lang, start: l.start, end: l.end,
    emotion: l.emo.emotion, intensity: l.emo.intensity, pcm: l.pcm, sr: SR, reaction: lines[i].reaction,
  }));
  const byStart = [...turns].sort((a, b) => a.start - b.start || a.index - b.index);
  for (let k = 1; k < byStart.length; k++) {
    const p = byStart[k - 1], q = byStart[k];
    if (p.speaker !== q.speaker && q.start < p.end - 1e-6) warnings.push(`line ${q.index + 1} starts ${(p.end - q.start).toFixed(2)} s before line ${p.index + 1} ends: both hosts talk at once there`);
  }

  // hosts
  const hosts: PlannedHost[] = [];
  for (let h = 0; h < 2; h++) {
    const c = o.cast[h];
    const model = isBuiltinHost(c.model) ? await resolveBuiltinHost(c.model) : inPath(c.model, `cast "${c.id}" model`, base);
    const files = resolveCharacter(model);
    const given = typeof c.mapping === 'string' ? loadMapping(inPath(c.mapping, `cast "${c.id}" mapping`, base)) : loadMapping(c.mapping ?? null);
    const side = given ? null : loadMapping(null, files.mappingPath);
    let mapping = given || side;
    let source: PlannedHost['mappingSource'] = given ? 'given' : 'sidecar';
    if (!mapping) {
      const L = await loadCharacter({ model, preset: 'wipe-tile', width: 256, height: 256 });
      try { mapping = L.mapping; } finally { await L.stage.close(); }
      source = 'proposed';
    }
    const m: Mapping = JSON.parse(JSON.stringify(mapping));
    const nod = nodMotion(m, files.kind === 'spine' && !files.binary ? files.skeleton : null);
    if (!nod && o.reactions !== false) warnings.push(`${c.id}: no "nod" motion in its mapping or model, so it listens without nodding (add motions.nod to the mapping)`);
    if (files.kind === 'live2d') warnings.push(`${c.id}: Live2D blinks come from the Cubism framework (seeded); they are not kept apart from the partner's`);
    if (files.kind === 'livliv') warnings.push(`${c.id}: LivLiv blinks come from the player's idle motion (seeded); they are not kept apart from the partner's`);
    hosts.push({
      id: c.id, name: c.name || c.id, side: sides[h], model, kind: files.kind, mapping: m, mappingSource: source,
      seed: c.seed ?? seedOf(c.id), rect: sides[h] === 'left' ? frame.left : frame.right, nod,
      blinks: [], blinksMoved: [], script: { lines: [] }, labels: [],
    });
  }

  // reactions
  const reactions: Reaction[] = hosts.flatMap((h) =>
    listenerReactions(turns, h.id, { nod: h.nod, partner: o.reactions !== false }).filter((r) => r.t < duration - 0.5 / fps));

  // blinks: each host keeps its own seeded rhythm; collisions are resolved by the one that is listening
  const talking = (id: string, f: number) => turns.some((u) => u.speaker === id && f >= F(u.start) && f < F(u.end));
  const sched = hosts.map((h) => {
    const b = h.kind === 'spine' ? h.mapping.blink : undefined;
    return b?.animation ? blinkSchedule(h.seed, b.interval || [2.5, 5.5], duration, fps) : [];
  });
  const sep = separateBlinks(sched[0], sched[1], (f) => !(talking(hosts[1].id, f) && !talking(hosts[0].id, f)), frames);
  hosts[0].blinks = sep.a; hosts[1].blinks = sep.b;
  for (const mv of sep.moved) hosts[mv.host === 'a' ? 0 : 1].blinksMoved.push({ from: mv.from, to: mv.to });

  // per-host scripts
  for (const h of hosts) {
    const b = h.kind === 'spine' ? h.mapping.blink : undefined;
    if (b?.animation) {
      const blinkAction: Action = { animation: b.animation, track: b.track ?? 3, loop: false, mix: 0 };
      h.mapping.motions = { ...(h.mapping.motions || {}), [BLINK_MOTION]: blinkAction };
      delete h.mapping.blink;
    }
    type Item = { start: number; order: number; label: string; line?: ScriptLine; emotion?: Emotion; intensity?: number; motion?: string };
    const items: Item[] = [];
    for (const u of turns) {
      if (u.speaker !== h.id) continue;
      const src = ts.lines[u.index];
      items.push({ start: u.start, order: 0, label: `line ${u.index + 1}`, line: {
        text: u.text, audio: src.audio, start: u.start, ...(src.pcm ? {} : { duration: +(u.end - u.start).toFixed(3) }),
        emotion: u.emotion, intensity: u.intensity, ...(lines[u.index].motion ? { motion: lines[u.index].motion } : {}),
      } });
      items.push({ start: u.end, order: 4, label: `after line ${u.index + 1}` }); // hold: no gap ever reaches render_clip's own 2.5 s rule
    }
    for (const r of reactions) {
      if (r.host !== h.id) continue;
      if (r.kind === 'emotion') items.push({ start: r.t + REACTION_RULES.cueLead, order: 1, label: `${r.rule} to line ${r.line + 1}`, emotion: r.emotion, intensity: r.intensity });
      else items.push({ start: r.t, order: 2, label: `${r.rule} to line ${r.line + 1}`, motion: r.motion });
    }
    for (const f of h.blinks) items.push({ start: f / fps, order: 3, label: `blink at frame ${f}`, motion: BLINK_MOTION });
    items.sort((a, b) => a.start - b.start || a.order - b.order);
    if (!items.length) items.push({ start: 0, order: 4, label: 'idle' });
    let cur: Emotion = 'neutral', curI = 0.3;
    const out: ScriptLine[] = [];
    items.forEach((it, k) => {
      if (it.line) { cur = it.line.emotion!; curI = it.line.intensity ?? 0.8; out.push(it.line); return; }
      if (it.emotion) { cur = it.emotion; curI = it.intensity ?? 0.6; }
      const next = items[k + 1]?.start ?? duration;
      out.push({ text: '', start: +it.start.toFixed(3), duration: +Math.max(0.01, next - it.start).toFixed(3), emotion: cur, intensity: curI, ...(it.motion ? { motion: it.motion } : {}) });
    });
    h.script = { lines: out, lang: o.script.lang, trim_silence: o.script.trim_silence, lead_in: 0, tail: 0 };
    h.labels = items.map((it) => it.label);
  }
  return { fps, frames, duration, width: frame.width, height: frame.height, layout, timed: ts, turns, reactions, hosts, warnings };
}

// ---------------------------------------------------------------- composite

const VIDEO_EXT = new Set(['.mp4', '.mov', '.webm', '.mkv', '.m4v', '.avi', '.gif']);

/** The preview backdrop as render_clip takes it: "#rrggbb" / "#rgb" (expanded), "checker" ("transparent" gives the
 *  checkerboard too, as in render_clip), or an image/video path (absolute; a path that does not exist is an error,
 *  never a silent slate). */
export function normalizeBackdrop(bg: string | undefined, base: string): string | undefined {
  if (bg === 'transparent') return 'checker';
  if (bg && /^#[0-9a-f]{3}$/i.test(bg)) return `#${[...bg.slice(1)].map((c) => c + c).join('')}`;
  return backgroundPath(bg, { cwd: base });
}

function checkBackdrop(bg: string | undefined, base: string): string | null {
  const b = normalizeBackdrop(bg, base);
  return !b || b === 'checker' || /^#[0-9a-f]{6}$/i.test(b) ? null : b;
}

/** Preview backdrop input: '#rrggbb', 'checker', an image (held) or a video (looped). */
function backdrop(bg: string | undefined, W: number, H: number, fps: number, base: string): { args: string[]; filter: string } {
  if (bg === 'checker') {
    const c = Math.max(8, Math.round(Math.min(W, H) / 40));
    return { args: ['-f', 'lavfi', '-i', `color=c=0xcfcfcf:s=${W}x${H}:r=${fps}`], filter: `geq=lum='if(eq(mod(floor(X/${c})+floor(Y/${c}),2),0),207,160)':cb=128:cr=128,format=rgba` };
  }
  if (!bg || /^#[0-9a-f]{6}$/i.test(bg)) {
    return { args: ['-f', 'lavfi', '-i', `color=c=0x${bg ? bg.slice(1) : '1d2230'}:s=${W}x${H}:r=${fps}`], filter: 'format=rgba' };
  }
  const p = checkBackdrop(bg, base)!;
  const fit = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=${fps},format=rgba`;
  return VIDEO_EXT.has(extname(p).toLowerCase())
    ? { args: ['-stream_loop', '-1', '-i', p], filter: fit }
    : { args: ['-loop', '1', '-framerate', String(fps), '-i', p], filter: fit };
}

export interface CompositeJob {
  width: number; height: number; fps: number; frames: number;
  layers: { dir: string; x: number; y: number }[];
  audio: string | null;
  background?: string;
  baseDir: string;
  outputs: { webm?: string; mov?: string; pngDir?: string; preview?: string };
  onFrame?: (done: number) => void;
}

/** One ffmpeg pass: the host tiles onto a transparent canvas at their offsets, then every requested output. */
export async function composite(j: CompositeJob): Promise<void> {
  const { width: W, height: H, fps, frames, outputs: o } = j;
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-nostats', '-progress', 'pipe:1'];
  for (const l of j.layers) args.push('-framerate', String(fps), '-start_number', '0', '-i', join(l.dir, 'frame_%05d.png'));
  let next = j.layers.length;
  const audioIdx = j.audio ? next++ : -1;
  if (j.audio) args.push('-i', j.audio);
  const wants = (['webm', 'mov', 'pngDir', 'preview'] as const).filter((k) => o[k]);
  if (!wants.length) throw new Error('no outputs requested');
  let fc = j.layers.map((l, i) => `[${i}:v]format=rgba${i === 0 ? `,pad=${W}:${H}:${l.x}:${l.y}:color=black@0` : ''}[l${i}]`).join(';');
  let last = 'l0';
  for (let i = 1; i < j.layers.length; i++) { fc += `;[${last}][l${i}]overlay=x=${j.layers[i].x}:y=${j.layers[i].y}:format=auto:eof_action=pass[c${i}]`; last = `c${i}`; }
  fc += `;[${last}]format=rgba${wants.length > 1 ? `,split=${wants.length}${wants.map((_, i) => `[v${i}]`).join('')}` : '[v0]'}`;
  if (o.preview) {
    const b = backdrop(j.background, W, H, fps, j.baseDir);
    const bi = next++;
    args.push(...b.args);
    fc += `;[${bi}:v]${b.filter}[bg];[bg][v${wants.indexOf('preview')}]overlay=format=auto:shortest=1,format=yuv420p[pv]`;
  }
  args.push('-filter_complex', fc);
  const threads = '4';
  const aud = (codec: string[]) => (audioIdx >= 0 ? ['-map', `${audioIdx}:a`, ...codec] : []);
  wants.forEach((k, i) => {
    const lab = k === 'preview' ? '[pv]' : `[v${i}]`;
    if (k === 'webm') {
      args.push('-map', lab, '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '28', '-deadline', 'good', '-cpu-used', '5',
        '-row-mt', '1', '-threads', threads, '-auto-alt-ref', '0', ...aud(['-c:a', 'libopus', '-b:a', '128k']), '-frames:v', String(frames), o.webm!);
    } else if (k === 'mov') {
      args.push('-map', lab, '-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', '-vendor', 'apl0', '-threads', threads,
        ...aud(['-c:a', 'pcm_s16le']), '-frames:v', String(frames), o.mov!);
    } else if (k === 'pngDir') {
      mkdirSync(o.pngDir!, { recursive: true });
      args.push('-map', lab, '-c:v', 'png', '-pix_fmt', 'rgba', '-start_number', '0', '-frames:v', String(frames), '-f', 'image2', join(o.pngDir!, 'frame_%05d.png'));
    } else {
      args.push('-map', lab, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-threads', threads, '-movflags', '+faststart',
        ...aud(['-c:a', 'aac', '-b:a', '160k']), '-frames:v', String(frames), o.preview!);
    }
  });
  await new Promise<void>((ok, fail) => {
    const ff = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '', buf = '';
    ff.stderr.on('data', (d) => { err = (err + d.toString()).slice(-4000); });
    ff.stdout.on('data', (d) => {
      buf += d.toString();
      const m = [...buf.matchAll(/frame=(\d+)/g)];
      if (m.length) j.onFrame?.(Number(m[m.length - 1][1]));
      buf = buf.slice(-200);
    });
    ff.on('error', (e) => fail(new Error(`could not run ffmpeg (${FFMPEG}): ${e.message}`)));
    ff.on('close', (code) => (code === 0 ? ok() : fail(new Error(`ffmpeg exited ${code}: ${err.trim()}`))));
  });
}

// ---------------------------------------------------------------- render

function safeName(s: string): string {
  return s.replace(/[^\w\-.가-힣ぁ-んァ-ン一-龥]+/g, '_').slice(0, 80) || 'dialogue';
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

const countFrames = (dir: string) => { try { return readdirSync(dir).length; } catch { return 0; } };

/** Small still of the result for the MCP client to look at (over a checkerboard where the output is transparent). */
async function thumbnail(out: { webm?: string; mov?: string; pngDir?: string; preview?: string }, t: number, fps: number, W: number, H: number, path: string): Promise<string | null> {
  const th = Math.min(480, H);
  const scale = `scale=-2:${th}:flags=lanczos`;
  const ck = Math.max(4, Math.round(th / 30));
  const checker = `color=c=0xcfcfcf:s=${Math.round((W * th) / H / 2) * 2}x${th},geq=lum='if(eq(mod(floor(X/${ck})+floor(Y/${ck}),2),0),207,160)':cb=128:cr=128,format=rgba`;
  try {
    if (out.preview) await run(FFMPEG, ['-v', 'error', '-y', '-ss', t.toFixed(3), '-i', out.preview, '-frames:v', '1', '-vf', scale, path]);
    else {
      const src = out.webm ? ['-c:v', 'libvpx-vp9', '-ss', t.toFixed(3), '-i', out.webm] : out.mov ? ['-ss', t.toFixed(3), '-i', out.mov]
        : ['-i', join(out.pngDir!, `frame_${String(Math.round(t * fps)).padStart(5, '0')}.png`)];
      await run(FFMPEG, ['-v', 'error', '-y', ...src, '-filter_complex', `${checker}[c];[0:v]format=rgba,${scale}[f];[c][f]overlay=format=auto`, '-frames:v', '1', path]);
    }
    return path;
  } catch { return null; }
}

export async function renderDialogue(o: DialogueOptions, hooks: { onProgress?: (p: DialogueProgress) => void } = {}) {
  const t0 = Date.now();
  const base = o.baseDir ?? process.cwd();
  const say = (progress: number, message: string) => hooks.onProgress?.({ progress: Math.max(0, Math.min(1, progress)), message });
  say(0, 'timing the script');
  const background = normalizeBackdrop(o.background, base); // fail before anything renders
  const plan = await planDialogue(o);
  const { fps, frames, width: W, height: H } = plan;
  const formats = (o.formats?.length ? o.formats : ['webm', 'preview']) as Format[];
  const outDir = outputPath(o.outDir, { cwd: base });
  mkdirSync(outDir, { recursive: true });
  const name = safeName(o.name || `duet-${stamp()}`);
  const layerDir = join(outDir, `${name}.layers`);
  rmSync(layerDir, { recursive: true, force: true });
  mkdirSync(layerDir, { recursive: true });
  const warnings = [...plan.warnings];
  try {
    // 1) each host into its own tile, one after the other: one headless Chrome and one ffmpeg at a time. Rendering
    //    both at once was measured as no faster (the composite encode dominates) with a higher peak, so it is gone.
    const dirs = plan.hosts.map((h, i) => join(layerDir, `host${i}_frames`));
    let current = plan.hosts[0].id;
    const poll = setInterval(() => say(0.02 + 0.68 * (dirs.reduce((s, d) => s + countFrames(d), 0) / (2 * frames)), `rendering ${current}`), 1000);
    const results: Awaited<ReturnType<typeof renderClip>>[] = [];
    try {
      for (const [i, h] of plan.hosts.entries()) {
        current = h.id;
        say(0.02 + 0.34 * i, `rendering ${h.id} (${i + 1}/2)`);
        results.push(await renderClip({
          model: h.model, mapping: h.mapping, preset: 'wipe-tile', width: h.rect.width, height: h.rect.height, placement: HOST_PLACEMENT,
          seed: h.seed, script: h.script, fps, formats: ['png'], outDir: layerDir, name: `host${i}`, duration: plan.duration, baseDir: base,
        }));
      }
    } finally { clearInterval(poll); }
    results.forEach((r, i) => {
      if (r.frames !== frames) throw new Error(`host ${plan.hosts[i].id} rendered ${r.frames} of ${frames} frames`);
      for (const w of r.warnings) {
        const m = /^line (\d+): (.*)$/.exec(w);
        const msg = m ? `${plan.hosts[i].labels[Number(m[1]) - 1] ?? `line ${m[1]}`}: ${m[2]}` : w;
        warnings.push(`${plan.hosts[i].id}: ${msg}`);
      }
    });

    // 2) one voice track
    let audio: string | null = null;
    const clips = plan.timed.lines.filter((l) => l.pcm).map((l) => ({ pcm: l.pcm!, start: l.start }));
    if (clips.length) { audio = join(outDir, `${name}.wav`); writeWav(audio, mix(clips, frames / fps)); }

    // 3) both tiles onto one transparent canvas, every output in one pass
    const outputs: { webm?: string; mov?: string; pngDir?: string; preview?: string } = {};
    if (formats.includes('webm')) outputs.webm = join(outDir, `${name}.webm`);
    if (formats.includes('mov')) outputs.mov = join(outDir, `${name}.mov`);
    if (formats.includes('png')) { outputs.pngDir = join(outDir, `${name}_frames`); rmSync(outputs.pngDir, { recursive: true, force: true }); }
    if (formats.includes('preview')) outputs.preview = join(outDir, `${name}.preview.mp4`);
    say(0.7, 'compositing');
    await composite({
      width: W, height: H, fps, frames, audio, background, baseDir: base, outputs,
      layers: plan.hosts.map((h, i) => ({ dir: dirs[i], x: h.rect.x, y: h.rect.y })),
      onFrame: (n) => say(0.7 + 0.28 * (n / frames), 'compositing'),
    });

    // 4) captions + timeline
    const lines = plan.turns.map((u) => {
      const l = plan.timed.lines[u.index];
      const host = plan.hosts.find((h) => h.id === u.speaker)!;
      return {
        index: u.index, speaker: u.speaker, name: host.name, text: u.text, start: u.start, end: u.end, emotion: u.emotion, intensity: u.intensity,
        source: l.emo.source, lang: l.emo.lang, ...(o.script.lines[u.index].motion ? { motion: o.script.lines[u.index].motion } : {}), timing: l.timing,
      };
    });
    const srt = join(outDir, `${name}.srt`);
    writeFileSync(srt, dialogueSrt(lines.map((l) => ({ speaker: l.name, text: l.text, start: l.start, end: l.end }))));
    const F = (t: number) => Math.max(0, Math.min(frames - 1, Math.round(t * fps)));
    const cast = plan.hosts.map((h, i) => ({
      id: h.id, name: h.name, side: h.side, model: h.model, kind: h.kind, mapping: h.mappingSource, seed: h.seed, rect: h.rect,
      character_rect: results[i].placement?.rect
        ? { x: +(h.rect.x + results[i].placement.rect.x).toFixed(1), y: +(h.rect.y + results[i].placement.rect.y).toFixed(1), width: +results[i].placement.rect.width.toFixed(1), height: +results[i].placement.rect.height.toFixed(1) }
        : null,
      nod: h.nod, blinks: h.blinks, blinks_moved: h.blinksMoved,
    }));
    const timeline = {
      fps, frames, duration: +(frames / fps).toFixed(3), width: W, height: H, layout: plan.layout,
      cast, lines,
      reactions: plan.reactions.map((r) => ({ ...r, frame: F(r.t) })),
      hosts: Object.fromEntries(plan.hosts.map((h, i) => {
        const tl = JSON.parse(readFileSync(join(layerDir, `host${i}.timeline.json`), 'utf8'));
        return [h.id, { cues: tl.cues }];
      })),
    };
    const timelinePath = join(outDir, `${name}.timeline.json`);
    writeFileSync(timelinePath, JSON.stringify(timeline, null, 1));
    const first = plan.turns[0];
    const thumb = await thumbnail(outputs, Math.min(plan.duration - 1 / fps, (first.start + first.end) / 2), fps, W, H, join(outDir, `${name}.thumb.png`));
    say(1, 'done');
    const counts: Record<string, number> = {};
    for (const r of plan.reactions) counts[r.rule] = (counts[r.rule] || 0) + 1;
    return {
      outputs: {
        ...(outputs.webm && { webm: outputs.webm }), ...(outputs.mov && { mov: outputs.mov }), ...(outputs.pngDir && { png_dir: outputs.pngDir }),
        ...(outputs.preview && { preview: outputs.preview }), ...(audio && { audio }), srt, timeline: timelinePath,
        ...(o.keepLayers && { layers: layerDir }),
      },
      fps, frames, duration: timeline.duration, size: [W, H], layout: plan.layout,
      cast: cast.map(({ blinks, ...c }) => ({ ...c, blinks: blinks.length })),
      lines: lines.map((l) => ({ index: l.index, speaker: l.speaker, start: l.start, end: l.end, emotion: l.emotion, intensity: l.intensity, text: l.text })),
      reactions: counts,
      thumbnail: thumb,
      render_seconds: +((Date.now() - t0) / 1000).toFixed(1),
      warnings: warnings.filter((w, i, a) => a.indexOf(w) === i),
    };
  } finally {
    if (!o.keepLayers) rmSync(layerDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- MCP tool

const emotionEnum = z.enum(EMOTIONS);

export const dialogueInput = {
  cast: z.array(z.object({
    id: z.string().min(1).max(40).describe('Short id that script lines use as `speaker`, e.g. "kyu".'),
    name: z.string().optional().describe('Speaker label in the SRT captions. Default: the id.'),
    model: z.string().describe(`A built-in host (${Object.keys(BUILTIN_HOSTS).map((k) => `"builtin:${k}"`).join(' or ')}: MIT sample characters drawn on first use, played through the Spine runtime) or any character render_clip takes: a Spine skeleton, a .livliv package or folder, a layered .psd, a PNGTuber set, or (experimental) a Live2D .model3.json. Absolute or '~/...' paths are safest. The two hosts may be of different kinds.`),
    mapping: z.union([z.string(), z.record(z.string(), z.any())]).optional().describe('Mapping JSON path or inline object, as in render_clip. Default: the sidecar next to the model, else auto-detected.'),
    seed: z.number().int().optional().describe('Blink rhythm seed. Default: a hash of the id, so the two hosts differ.'),
    side: z.enum(['left', 'right']).optional().describe('Which side of the frame. Default: first host left, second right.'),
  })).length(2).describe('Exactly two hosts.'),
  script: z.object({
    lines: z.array(z.object({
      speaker: z.string().describe('The id of the cast member who says this line.'),
      text: z.string().describe('What they say: drives emotion tagging, timing without audio, text lip sync, and where the listener nods (after . ! ? … 。！？).'),
      audio: z.string().optional().describe('Voice file for this line (wav/mp3/ogg/flac/m4a). The line lasts as long as the audio; the listener also nods at pauses of 350 ms or more in it.'),
      emotion: emotionEnum.optional().describe('Your emotion call for this line (wins over the built-in KR/JP/EN lexicon).'),
      intensity: z.number().min(0).max(1).optional().describe('0..1. The listener mirrors surprised/angry/sad/happy lines of intensity 0.6 or more (caller emotions default to 0.8).'),
      motion: z.string().optional().describe('Gesture for the speaker at the line start (mapping motion name, e.g. "wave" or "nod" on the built-in hosts).'),
      start: z.number().min(0).optional().describe('Absolute start in seconds. Default: after the previous line plus `gap`.'),
      duration: z.number().positive().optional().describe('Seconds for a line without audio. Default: estimated from the text.'),
      reaction: z.union([
        z.literal(false),
        z.object({
          emotion: emotionEnum.optional().describe('Emotion the listener shows 0.3 s after this line starts, instead of the rules\' pick.'),
          intensity: z.number().min(0).max(1).optional().describe('Strength of that emotion. Default 0.6.'),
          motion: z.string().nullable().optional().describe('One gesture for the listener at that moment instead of the automatic nods; null = no nods for this line.'),
        }),
      ]).optional().describe('Override the listener\'s reaction to this line, or false for none (listener stays neutral and still).'),
    })).min(1).describe('The lines in order.'),
    lang: z.enum(['auto', 'ko', 'ja', 'en']).optional().describe('Language for emotion/lip-sync/punctuation rules. Default: detect per line.'),
    gap: z.number().min(0).optional().describe('Seconds between lines without an explicit start. Default 0.35.'),
    lead_in: z.number().min(0).optional().describe('Seconds before the first line. Default 0.4.'),
    tail: z.number().min(0).optional().describe('Seconds after the last line. Default 0.6.'),
    trim_silence: z.boolean().optional().describe('Cut leading/trailing silence of each line\'s audio (default true).'),
  }),
  layout: z.enum(Object.keys(DUO_LAYOUTS) as [LayoutName, ...LayoutName[]]).optional().describe(Object.entries(DUO_LAYOUTS).map(([k, v]) => `${k}: ${v.width}x${v.height}, ${v.description}`).join('. ') + '. Default duo-shorts.'),
  width: z.number().int().optional().describe('Custom canvas width (even); the layout scales with it.'),
  height: z.number().int().optional().describe('Custom canvas height (even).'),
  reactions: z.boolean().optional().describe('Rule-based listener reactions (default true). false: the listener only idles and blinks.'),
  formats: z.array(z.enum(['webm', 'mov', 'png', 'preview'])).optional().describe('Default ["webm", "preview"]. webm = VP9 alpha, mov = ProRes 4444 alpha, png = RGBA sequence, preview = H.264 over `background`.'),
  background: z.string().optional().describe('Preview backdrop: "#rrggbb", "checker" ("transparent" also gives the checkerboard), or an image/video path (videos loop; their audio is not used). A path that does not exist is an error. Default dark slate.'),
  out_dir: z.string().optional().describe('Output folder (\'~/...\' works). Default $RIGCAST_OUT_DIR or ~/rigcast-renders. A relative folder goes under the server\'s working directory, or under the default folder when that directory is \'/\' or read-only.'),
  name: z.string().optional().describe('Base file name. Default duet-<timestamp>.'),
  fps: z.number().int().min(1).max(60).optional().describe('Frames per second. Default 30.'),
  keep_layers: z.boolean().optional().describe('Keep the per-host PNG tiles (<name>.layers/). Default false.'),
};

type DialogueArgs = { [K in keyof typeof dialogueInput]: z.infer<(typeof dialogueInput)[K]> };

/** Tool arguments (snake_case) -> renderDialogue options. */
export function dialogueOptions(a: DialogueArgs): DialogueOptions {
  return {
    cast: a.cast as CastMember[], script: a.script as DialogueOptions['script'], layout: a.layout, width: a.width, height: a.height,
    reactions: a.reactions, formats: a.formats as Format[] | undefined, background: a.background, outDir: a.out_dir, name: a.name, fps: a.fps,
    keepLayers: a.keep_layers,
  };
}

export const DIALOGUE_DESCRIPTION = 'Renders a scripted two-host dialogue (banter, 掛け合い, 만담) into ONE transparent clip. '
  + 'Each line has a `speaker`; that host talks with lip sync from its audio (or text), the other host listens: rule-based reactions mirror the speaker\'s strong emotion 0.3 s into the line, nod at sentence ends and audio pauses (at least 1.2 s apart), and go back to neutral within 1 s after the line instead of freezing. '
  + 'The listener\'s lip-sync mouth stays shut (an expression\'s own mouth shape, e.g. surprised, still shows), the two hosts never overlap on screen, and their blink onsets are kept at least 6 frames apart. '
  + 'Override any reaction per line with `reaction`, or pass your own `emotion`/`intensity`/`motion` per line. '
  + 'Try it with no files: cast [{id:"kyu", model:"builtin:kyu"}, {id:"tally", model:"builtin:tally"}]. '
  + 'Deterministic on a given machine and GL backend: the same call gave the same frames. Outputs: webm/mov/png/preview of the whole canvas, one mixed WAV, a speaker-labelled SRT, '
  + 'and a timeline JSON (line times, speaker, every generated reaction and blink). The hosts render one after the other at tile size, then one ffmpeg pass composites them: on a 14 s 1080x1920 test this took about 1.15x the time of a single-host render_clip of the same size, with a lower peak memory. '
  + 'Like render_clip it runs as a job: if it is not finished after `wait_s` seconds it answers {status: "running", job_id}; then call render_status.';

/** Every input file a dialogue reads (absolute; built-in hosts and colours left out). Missing files fail here. */
function dialogueInputs(o: DialogueOptions): { models: string[]; files: string[] } {
  const base = o.baseDir ?? process.cwd();
  const models: string[] = [], files: string[] = [];
  for (const c of o.cast || []) {
    if (!isBuiltinHost(c.model)) models.push(inPath(c.model, `cast "${c.id}" model`, base));
    if (typeof c.mapping === 'string') files.push(inPath(c.mapping, `cast "${c.id}" mapping`, base));
  }
  (o.script?.lines || []).forEach((l, i) => { if (l.audio) files.push(inPath(l.audio, `line ${i + 1} audio`, base)); });
  const bg = checkBackdrop(o.background, base);
  if (bg) files.push(bg);
  return { models, files: [...models, ...files] };
}

const outputsExist = (r: any) => Object.values(r?.outputs ?? {}).every((p) => typeof p === 'string' && existsSync(p));

/** Registers render_dialogue on a server. It runs as a job (jobs.ts), like render_clip: a call that is not finished
 *  after `wait_s` answers {status: "running", job_id}, render_status waits for it, and an identical retry attaches. */
export function registerDialogueTool(server: McpServer): void {
  server.registerTool('render_dialogue', {
    title: 'Render a two-host dialogue',
    description: DIALOGUE_DESCRIPTION,
    inputSchema: {
      ...dialogueInput,
      wait_s: z.number().min(0).max(600).optional().describe('Seconds to wait for the render before answering with {status: "running", job_id} (then call render_status). Default 45, max 600. The render continues either way.'),
    },
  }, async (a, extra) => {
    try {
      await ensureFfmpeg();
      const opts = dialogueOptions(a as DialogueArgs);
      const { models, files } = dialogueInputs(opts);
      const stamps = (models.length ? models : ['']).map((m) => inputStamps(files, m));
      const { job } = startJob('render_dialogue', { ...opts, cwd: process.cwd(), stamps }, (onProgress) => renderDialogue(opts, {
        onProgress: (p) => onProgress({ stage: p.message, done: Math.round(p.progress * 1000), total: 1000 } satisfies JobProgress),
      }), { reusable: outputsExist });
      const answer: { content: any[]; isError?: boolean } = await jobAnswer(job, a.wait_s ?? 45, extra);
      const thumb = job.status === 'done' ? (job.result as any)?.thumbnail : null;
      if (thumb && existsSync(thumb)) answer.content.push({ type: 'image', data: readFileSync(thumb).toString('base64'), mimeType: 'image/png' });
      return answer;
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: `rigcast error: ${(e as Error)?.message || e}` }] };
    }
  });
}

// Listener behaviour for two-host dialogue (render_dialogue). Pure, deterministic rules with fixed constants:
// the same script always gives the same reactions. They are heuristics in the spirit of rule-based listening
// agents (Maatman, Gratch & Marsella 2005; Gratch et al. 2006; Ward & Tsukahara 2000), not a model of how
// people really listen.
import type { Emotion, Lang } from './emotion.js';
import { syllables } from './lipsync.js';

export const REACTION_RULES = {
  contagious: ['surprised', 'angry', 'sad', 'happy'] as Emotion[],
  contagionMin: 0.6,     // partner intensity that gets mirrored
  mirrorIntensity: 0.6,  // the listener shows the mirrored emotion at this intensity
  latency: 0.3,          // s after the partner line starts: the listener's emotion change shows
  release: 0.5,          // s after the partner line ends: a mirrored emotion goes back to neutral...
  staleLimit: 1.0,       // ...unless something else decides the listener's face by then
  settleGap: 2.5,        // after its own line, a host that hears nothing for longer than this settles...
  settleAfter: 1.2,      // ...to neutral this long after its line ended (render_clip's own rule, made explicit)
  nodGap: 1.2,           // s between two nods of the same host
  pauseMin: 0.35,        // s of silence inside a line that counts as a pause
  snap: 0.6,             // s: a punctuation estimate this close to a real audio pause moves onto the pause
  blinkSep: 6,           // frames between the two hosts' blink onsets
  blinkOwnGap: 12,       // frames between two blinks of the same host after a shift
  cueLead: 0.15,         // render_clip shows a line's emotion this long before the line starts
};

export type ReactionSpec = { emotion?: Emotion; intensity?: number; motion?: string | null } | false;

/** One timed line of the dialogue, as the rules see it. */
export interface Turn {
  index: number;
  speaker: string;
  text: string;
  lang: Lang;
  start: number;
  end: number;
  emotion: Emotion;
  intensity: number;
  pcm?: Float32Array;    // the line's (trimmed) voice, if any
  sr?: number;
  reaction?: ReactionSpec;
}

export type ReactionRule = 'contagion' | 'attentive' | 'release' | 'settle' | 'override' | 'off'
  | 'aizuchi-punctuation' | 'aizuchi-pause' | 'override-motion';

/** A generated change on one host. t is when it shows on screen (seconds). */
export interface Reaction {
  host: string;
  line: number;           // the dialogue line that caused it
  t: number;
  kind: 'emotion' | 'motion';
  emotion?: Emotion;
  intensity?: number;
  motion?: string;
  rule: ReactionRule;
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** Interior pauses (onset, length) in seconds: 10 ms windows quieter than max(-50 dBFS, loud level - 30 dB) for at least `minLen`. */
export function audioPauses(pcm: Float32Array, sr: number, minLen = REACTION_RULES.pauseMin): { at: number; len: number }[] {
  const win = Math.max(1, Math.round(sr * 0.01));
  const n = Math.floor(pcm.length / win);
  if (n < 3) return [];
  const db: number[] = new Array(n);
  for (let w = 0; w < n; w++) {
    let e = 0;
    for (let k = w * win; k < (w + 1) * win; k++) e += pcm[k] * pcm[k];
    db[w] = 10 * Math.log10(e / win + 1e-12);
  }
  const sorted = [...db].sort((a, b) => a - b);
  const loud = sorted[Math.floor(0.95 * (n - 1))];
  const thr = Math.max(-50, loud - 30);
  const out: { at: number; len: number }[] = [];
  let first = db.findIndex((d) => d >= thr);
  let last = n - 1 - [...db].reverse().findIndex((d) => d >= thr);
  if (first < 0) return [];
  for (let w = first; w <= last; w++) {
    if (db[w] >= thr) continue;
    let e = w;
    while (e <= last && db[e] < thr) e++;
    const len = ((e - w) * win) / sr;
    if (len >= minLen) out.push({ at: r3((w * win) / sr), len: r3(len) });
    w = e;
  }
  return out;
}

/**
 * Where sentences end inside a line, in seconds from the line start: the end of the syllable before each run of
 * sentence-final punctuation (. ! ? … ~ and their full-width forms), using the same time split as the text lip sync.
 */
export function sentenceEnds(text: string, lang: Lang, seconds: number): number[] {
  const sy = syllables(text, lang);
  const pauses = sy.reduce((s, x) => s + (x.pause || 0), 0);
  const voicedW = sy.reduce((s, x) => s + x.weight, 0) || 1;
  const voicedT = Math.max(0.2, seconds - Math.min(pauses, seconds * 0.4));
  const per = voicedT / voicedW;
  const out: number[] = [];
  let t = 0;
  let inRun = false;
  for (const s of sy) {
    if (s.pause) {
      const final = s.pause >= 0.25; // syllables(): 0.28-0.3 s after . ! ? …, 0.16 s after commas
      if (final && !inRun && t > 0) out.push(r3(Math.min(t, seconds)));
      inRun = inRun || final;
      t += Math.min(s.pause, seconds * 0.4 * (s.pause / Math.max(pauses, 1e-6)));
      continue;
    }
    inRun = false;
    t += per * s.weight;
  }
  return out;
}

/** Candidate nod times (absolute seconds) for one partner line: sentence ends and audio pauses, snapped together. */
export function nodCandidates(turn: Turn): { t: number; rule: 'aizuchi-punctuation' | 'aizuchi-pause' }[] {
  const dur = turn.end - turn.start;
  const pauses = turn.pcm ? audioPauses(turn.pcm, turn.sr ?? 48000) : [];
  const ends = sentenceEnds(turn.text, turn.lang, dur);
  const out: { t: number; rule: 'aizuchi-punctuation' | 'aizuchi-pause' }[] = pauses.map((p) => ({ t: p.at, rule: 'aizuchi-pause' as const }));
  for (const e of ends) {
    // with a voice track, a sentence end that sits next to a real pause is that pause
    if (pauses.some((p) => Math.abs(p.at - e) <= REACTION_RULES.snap)) continue;
    out.push({ t: e, rule: 'aizuchi-punctuation' });
  }
  return out.map((c) => ({ ...c, t: r3(turn.start + c.t) })).sort((a, b) => a.t - b.t);
}

function speaksAt(turns: Turn[], host: string, t: number): boolean {
  return turns.some((u) => u.speaker === host && t >= u.start - REACTION_RULES.cueLead - 1e-9 && t <= u.end + 1e-9);
}

/**
 * Listener reactions of `host` to everyone else's lines.
 *   contagion: partner emotion in surprised/angry/sad/happy at intensity >= 0.6 is mirrored at 0.6, 0.3 s after the line starts;
 *   attentive: otherwise the listener goes to neutral at the same moment;
 *   release:   a mirrored emotion goes back to neutral 0.5 s after the line ends, unless the host's own line or the
 *              next reaction decides its face within 1.0 s of the end;
 *   aizuchi:   a nod at each sentence end (by syllable position) and each audio pause >= 350 ms, nods >= 1.2 s apart;
 *   settle:    after its own line, a host that hears nothing for > 2.5 s goes neutral 1.2 s after its line;
 *   `reaction` on a line overrides the emotion and/or replaces the nods (motion: a gesture name, or null for none); false turns it all off (neutral, no nods).
 * With opts.partner false only the settle rule runs.
 * Changes that would fall inside the host's own lines are dropped: while it talks, its own line decides.
 */
export function listenerReactions(turns: Turn[], host: string, opts: { nod?: string | null; partner?: boolean } = {}): Reaction[] {
  const R = REACTION_RULES;
  const nod = opts.nod === undefined ? 'nod' : opts.nod;
  const listen = opts.partner !== false; // false: only the settle rule (what render_clip would do on its own)
  const sorted = [...turns].sort((a, b) => a.start - b.start || a.index - b.index);
  const out: Reaction[] = [];
  // emotion decisions in time order (own lines included) to know what is in effect when
  const decisions: { t: number; emotion: Emotion }[] = [];
  for (const u of sorted) if (u.speaker === host) decisions.push({ t: Math.max(0, u.start - R.cueLead), emotion: u.emotion });

  for (const u of sorted) {
    if (u.speaker === host || !listen) continue;
    const t = r3(u.start + R.latency);
    let emo: Emotion = 'neutral', inten = 0.3, rule: ReactionRule = 'attentive';
    if (u.reaction === false) rule = 'off';
    else if (u.reaction && u.reaction.emotion) { emo = u.reaction.emotion; inten = u.reaction.intensity ?? R.mirrorIntensity; rule = 'override'; }
    else if (R.contagious.includes(u.emotion) && u.intensity >= R.contagionMin - 1e-9) { emo = u.emotion; inten = R.mirrorIntensity; rule = 'contagion'; }
    if (!speaksAt(turns, host, t)) {
      out.push({ host, line: u.index, t, kind: 'emotion', emotion: emo, intensity: inten, rule });
      decisions.push({ t, emotion: emo });
    }
    // gestures
    if (u.reaction === false) continue;
    if (u.reaction && u.reaction.motion !== undefined) {
      if (u.reaction.motion && !speaksAt(turns, host, t)) out.push({ host, line: u.index, t, kind: 'motion', motion: u.reaction.motion, rule: 'override-motion' });
      continue;
    }
    if (!nod) continue;
    for (const c of nodCandidates(u)) {
      if (speaksAt(turns, host, c.t)) continue;
      out.push({ host, line: u.index, t: c.t, kind: 'motion', motion: nod, rule: c.rule });
    }
  }

  // nods at least nodGap apart (any line), earliest first
  const motions = out.filter((r) => r.kind === 'motion').sort((a, b) => a.t - b.t);
  const keep = new Set<Reaction>();
  let lastNod = -Infinity;
  for (const m of motions) {
    if (m.rule === 'override-motion') { keep.add(m); continue; }
    if (m.t - lastNod >= R.nodGap - 1e-9) { keep.add(m); lastNod = m.t; }
  }

  // release and settle: never leave a face that nothing decided recently
  decisions.sort((a, b) => a.t - b.t);
  const stateAt = (t: number): Emotion => {
    let e: Emotion = 'neutral';
    for (const d of decisions) if (d.t <= t + 1e-9) e = d.emotion; else break;
    return e;
  };
  const nextDecisionAfter = (t: number) => decisions.find((d) => d.t > t + 1e-9)?.t ?? Infinity;
  const extra: Reaction[] = [];
  for (const u of sorted) {
    if (u.speaker === host) {
      // settle after own line when nobody talks for a while
      const nextTalk = sorted.find((v) => v !== u && v.start >= u.start && v.start > u.end - 1e-9);
      const quiet = (nextTalk ? nextTalk.start : Infinity) - u.end;
      const t = r3(u.end + R.settleAfter);
      if (quiet > R.settleGap && nextDecisionAfter(u.end) > t && stateAt(t) !== 'neutral' && !speaksAt(turns, host, t)) {
        extra.push({ host, line: u.index, t, kind: 'emotion', emotion: 'neutral', intensity: 0.3, rule: 'settle' });
        decisions.push({ t, emotion: 'neutral' });
        decisions.sort((a, b) => a.t - b.t);
      }
      continue;
    }
    if (!listen) continue;
    const t = r3(u.end + R.release);
    // a line shorter than the latency gets its reaction after it ends: judge the face once that reaction shows
    const seen = Math.max(u.end, r3(u.start + R.latency));
    if (stateAt(seen) === 'neutral') continue;
    if (nextDecisionAfter(seen) <= u.end + R.staleLimit + 1e-9) continue;
    if (speaksAt(turns, host, t)) continue;
    extra.push({ host, line: u.index, t, kind: 'emotion', emotion: 'neutral', intensity: 0.3, rule: 'release' });
    decisions.push({ t, emotion: 'neutral' });
    decisions.sort((a, b) => a.t - b.t);
  }
  return [...out.filter((r) => r.kind === 'emotion' || keep.has(r)), ...extra].sort((a, b) => a.t - b.t || (a.kind === b.kind ? 0 : a.kind === 'emotion' ? -1 : 1));
}

// ---------------------------------------------------------------- turn taking

/**
 * A turn change gets at least one frame in which neither mouth moves. A line's mouth track covers `frames` frames
 * from its first frame; when the other host's next line would start on one of them, that line moves to the first
 * free frame, and so does every later line that was timed after it. Lines with an explicit start never move: they
 * get a warning instead.
 */
export function spaceTurns(lines: { speaker: string; start: number; end: number; explicit: boolean; frames: number }[], fps: number): { start: number; end: number }[] & { warnings?: string[] } {
  const F = (t: number) => Math.round(t * fps);
  const out: { start: number; end: number }[] & { warnings?: string[] } = [];
  out.warnings = [];
  let shift = 0;
  lines.forEach((l, k) => {
    if (l.explicit) shift = 0;
    let s = l.start + shift, e = l.end + shift;
    const p = k > 0 ? { ...lines[k - 1], ...out[k - 1] } : null;
    if (p && p.speaker !== l.speaker && F(s) < F(p.start) + p.frames) {
      if (l.explicit) out.warnings!.push(`line ${k + 1} starts while line ${k}'s mouth is still moving (explicit start): both mouths move on the same frame`);
      else { const d = (F(p.start) + p.frames) / fps - s; s += d; e += d; shift += d; }
    }
    out.push({ start: +s.toFixed(3), end: +e.toFixed(3) });
  });
  return out;
}

// ---------------------------------------------------------------- blinks

function mulberry32(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A host's own blink onsets (frames): the same seeded rhythm render_clip uses for a mapping's blink animation. */
export function blinkSchedule(seed: number, interval: [number, number], duration: number, fps: number): number[] {
  const frames = Math.max(1, Math.round(duration * fps));
  const rnd = mulberry32(seed * 7919 + 13);
  const [lo, hi] = interval;
  const out: number[] = [];
  for (let t = 0.8 + rnd() * 1.5; t < duration; t += lo + rnd() * (hi - lo)) out.push(Math.max(0, Math.min(frames - 1, Math.round(t * fps))));
  return out;
}

/**
 * Keep two hosts' blink onsets at least `sep` frames apart. On a collision the host that is listening at that
 * moment moves its blink (when both or neither talk, host B moves) to the nearest frame that is `sep` away from
 * every partner onset and `ownGap` away from its own other blinks; ties go later. Returns new arrays.
 */
export function separateBlinks(a: number[], b: number[], bYields: (frame: number) => boolean, frames: number,
  sep = REACTION_RULES.blinkSep, ownGap = REACTION_RULES.blinkOwnGap): { a: number[]; b: number[]; moved: { host: 'a' | 'b'; from: number; to: number }[] } {
  const A = [...a].sort((x, y) => x - y), B = [...b].sort((x, y) => x - y);
  const moved: { host: 'a' | 'b'; from: number; to: number }[] = [];
  const ok = (x: number, other: number[], own: number[], k: number) => x >= 0 && x < frames
    && other.every((o) => Math.abs(o - x) >= sep) && own.every((o, i) => i === k || Math.abs(o - x) >= ownGap);
  for (let guard = 0; guard < 4 * (A.length + B.length) + 8; guard++) {
    let hit: [number, number] | null = null;
    for (let i = 0; i < A.length && !hit; i++) for (let j = 0; j < B.length; j++) if (Math.abs(A[i] - B[j]) < sep) { hit = [i, j]; break; }
    if (!hit) break;
    const [i, j] = hit;
    const yB = bYields(Math.min(A[i], B[j]));
    const own = yB ? B : A, other = yB ? A : B, k = yB ? j : i;
    const x = own[k];
    let to = -1;
    for (let d = 1; d < frames && to < 0; d++) {
      if (ok(x + d, other, own, k)) to = x + d;
      else if (ok(x - d, other, own, k)) to = x - d;
    }
    if (to < 0) { own.splice(k, 1); moved.push({ host: yB ? 'b' : 'a', from: x, to: -1 }); continue; } // nowhere to go: drop it
    own[k] = to;
    own.sort((p, q) => p - q);
    moved.push({ host: yB ? 'b' : 'a', from: x, to });
  }
  return { a: A, b: B, moved };
}

/** Deterministic 31-bit seed from a host id (FNV-1a). */
export function seedOf(id: string): number {
  let h = 0x811c9dc5;
  for (const ch of id) { h ^= ch.codePointAt(0)!; h = Math.imul(h, 0x01000193) >>> 0; }
  return (h & 0x7fffffff) || 1;
}

// ---------------------------------------------------------------- captions

function srtTime(t: number): string {
  const ms = Math.max(0, Math.round(t * 1000));
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
}

/** Speaker-labelled SRT: one cue per line, "<speaker>: <text>", times from the dialogue timeline. */
export function dialogueSrt(lines: { speaker: string; text: string; start: number; end: number }[]): string {
  return lines.map((l, i) => `${i + 1}\n${srtTime(l.start)} --> ${srtTime(l.end)}\n${l.speaker}: ${l.text.replace(/\r?\n/g, ' ').trim()}\n`).join('\n');
}

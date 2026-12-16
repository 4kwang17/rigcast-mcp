// Model mapping: which animation / expression / motion plays for an emotion, how the mouth is driven.
// Stored as JSON next to the model (<model>.rigcast.json) or passed inline by the caller.
import { existsSync, readFileSync } from 'node:fs';
import { EMOTIONS, type Emotion } from './emotion.js';

export interface Action {
  animation?: string;   // Spine animation name
  track?: number;       // Spine track (default 1 for emotions, 2 for motions)
  loop?: boolean;
  mix?: number;         // seconds of crossfade
  alpha?: number;       // 0..1 mix strength
  expression?: string | null; // Live2D expression name (null = reset)
  motion?: { group: string; index?: number }; // Live2D motion
}

export type MouthConfig =
  | { mode: 'parameter'; openParam: string; formParam?: string; gain?: number; formWeight?: number }
  | { mode: 'attachment'; slot: string; closed?: string; half?: string; open?: string; vowels?: Partial<Record<'a' | 'i' | 'u' | 'e' | 'o', string>>; gain?: number; threshold?: number; openThreshold?: number }
  | { mode: 'animation'; animation: string; track?: number; style?: 'alpha' | 'scrub'; gain?: number }
  | { mode: 'bone'; bone: string; property?: 'scaleY' | 'scaleX' | 'y' | 'x' | 'rotation'; min?: number; max?: number; gain?: number };

export interface Mapping {
  kind?: 'spine' | 'live2d' | 'livliv';
  skin?: string;
  pma?: boolean;
  scale?: number;
  hideSlots?: string[];
  frame?: { x: number; y: number; width: number; height: number }; // bounds override, model units
  crop?: number;                              // bust crop for this rig (used by bust/wipe presets unless placement.crop is given)
  idle?: string;                              // Spine idle animation (track 0, looped)
  emotions?: Partial<Record<Emotion, Action>>;
  motions?: Record<string, Action>;           // named gestures a script line can ask for
  mouth?: MouthConfig;
  blink?: { animation: string; track?: number; interval?: [number, number] };
  defaultMix?: number;
  notes?: string[];
}

const FALLBACK: Partial<Record<Emotion, Emotion[]>> = {
  embarrassed: ['happy'],
  thinking: ['neutral'],
  surprised: ['happy'],
  angry: ['sad'],
};

/** Load a mapping from a path or inline object; returns null when there is none. */
export function loadMapping(m: string | Mapping | undefined | null, sidecar?: string): Mapping | null {
  if (m && typeof m === 'object') return m;
  const p = typeof m === 'string' ? m : sidecar;
  if (p && existsSync(p)) return JSON.parse(readFileSync(p, 'utf8')) as Mapping;
  if (typeof m === 'string') throw new Error(`mapping not found: ${m}`);
  return null;
}

/** Action for an emotion with a fallback chain; null means "neutral" (clear the emotion layer). */
export function emotionAction(map: Mapping, e: Emotion): { action: Action | null; used: Emotion } {
  const tried: Emotion[] = [e, ...(FALLBACK[e] || [])];
  for (const x of tried) {
    if (x === 'neutral') return { action: map.emotions?.neutral ?? null, used: 'neutral' };
    const a = map.emotions?.[x];
    if (a) return { action: a, used: x };
  }
  return { action: map.emotions?.neutral ?? null, used: 'neutral' };
}

// ---------------------------------------------------------------- auto-detection

const KEYWORDS: Record<Exclude<Emotion, 'neutral'>, RegExp> = {
  happy: /happy|smile|joy|laugh|glad|fun|delight|warai|egao|笑|喜|嬉|楽|ニコ/i,
  sad: /sad|cry|tear|sorrow|lonely|down|shobon|悲|泣|哀|涙|寂/i,
  angry: /ang|mad|rage|furious|irritat|pout|怒|ムカ|憤/i,
  surprised: /surpri|shock|startl|wow|gasp|odoro|驚|びっくり/i,
  embarrassed: /embarr|shy|blush|flust|tere|照|恥|赤面/i,
  thinking: /think|ponder|wonder|hmm|confus|question|kangae|考|悩|困/i,
};
const IDLE_RE = /^(idle|idle_?0?1|wait|stand|breath|loop|default|animation)$|idle|wait|breath|stand/i;
const BLINK_RE = /blink|eye_?close|wink|まばたき|瞬/i;
const MOUTH_ANIM_RE = /_M$|mouth|lipsync|lip[_-]?sync|(^|[_\-\s.])lips?([_\-\s.]|$)|talk|speak|kuchi|口/i;
const GESTURE_RE = /_A$|nod|wave|bow|jump|shake|point|clap|gesture|tap|greet|hello|pose|turn/i;
const MOUTH_SLOT_RE = /mouth|(^|[_\-\s.])lips?([_\-\s.]|$)|kuchi|口/i;

interface SpineInfo {
  animations: { name: string; duration: number }[];
  slots: { name: string; bone: string; setup: string | null; attachments: string[] }[];
  bones: string[];
  skins: string[];
}

function vowelOf(name: string): 'a' | 'i' | 'u' | 'e' | 'o' | null {
  const m = /(?:^|[_\-\s.])(a|i|u|e|o)$/i.exec(name) || /mouth[_-]?(a|i|u|e|o)\b/i.exec(name);
  return m ? (m[1].toLowerCase() as any) : null;
}

/** Propose a mapping for a Spine rig from its animation / slot / bone names. */
export function proposeSpineMapping(info: SpineInfo): Mapping {
  const notes: string[] = [];
  const names = info.animations.map((a) => a.name);
  const used = new Set<string>();
  const pick = (re: RegExp, pool = names) => pool.find((n) => !used.has(n) && re.test(n));

  const exactIdle = names.find((n) => /^idle$/i.test(n)) || names.find((n) => /^idle[_-]?0?1$/i.test(n));
  const idle = exactIdle || pick(IDLE_RE) || names[0];
  if (idle) used.add(idle);

  // mouth: attachment slot > dedicated animation > bone
  let mouth: MouthConfig | undefined;
  const slot = info.slots.find((s) => MOUTH_SLOT_RE.test(s.name) && s.attachments.length >= 2);
  if (slot) {
    const atts = slot.attachments;
    const vowels: Record<string, string> = {};
    for (const a of atts) { const v = vowelOf(a); if (v && !vowels[v]) vowels[v] = a; }
    const open = atts.find((a) => /open|wide|_a$|aa|oooo|shout/i.test(a)) || vowels.a;
    const half = atts.find((a) => /half|mid|small|_e$|_i$|grind/i.test(a) && a !== open);
    mouth = { mode: 'attachment', slot: slot.name, ...(half ? { half } : {}), ...(open ? { open } : {}), ...(Object.keys(vowels).length >= 3 ? { vowels } : {}) };
    if (!open && !half) {
      // nothing recognisable: use the two most "open sounding" attachments in order
      mouth = { mode: 'attachment', slot: slot.name, half: atts[0], open: atts[atts.length - 1] };
      notes.push(`mouth slot "${slot.name}" attachment names were not recognisable; check half/open`);
    }
  } else {
    // memorial-lobby-style dedicated mouth tracks (Talk_01_M) first; never take a body action track (Talk_01_A)
    const anim = pick(/_M$/) || names.find((n) => !used.has(n) && MOUTH_ANIM_RE.test(n) && !/_A$/.test(n));
    if (anim) {
      used.add(anim);
      mouth = { mode: 'animation', animation: anim, track: 4, style: 'alpha' };
      if (/_M$/.test(anim)) notes.push(`"${anim}" looks like a memorial-lobby-style mouth track (Talk_xx_M); it is played on track 4 and faded by the voice envelope`);
    } else {
      const bone = info.bones.find((b) => /(^|[_\-\s.])(mouth|jaw|lips?)([_\-\s.]|$)|口/i.test(b));
      if (bone) {
        mouth = { mode: 'bone', bone, property: 'scaleY', min: 1, max: 1.8 };
        notes.push(`mouth driven by scaling bone "${bone}"; tune min/max`);
      } else notes.push('no mouth slot, mouth animation or mouth bone found: lip sync is off until you add mouth to the mapping');
    }
  }

  const blink = pick(BLINK_RE);
  if (blink) used.add(blink);

  const emotions: Partial<Record<Emotion, Action>> = {};
  for (const e of Object.keys(KEYWORDS) as Exclude<Emotion, 'neutral'>[]) {
    const n = pick(KEYWORDS[e]);
    if (n) { used.add(n); emotions[e] = { animation: n, track: 1, loop: true, mix: 0.25 }; }
  }
  const motions: Record<string, Action> = {};
  for (const n of names) {
    if (used.has(n)) continue;
    if (GESTURE_RE.test(n)) motions[n] = { animation: n, track: 2, loop: false, mix: 0.2 };
  }
  if (!Object.keys(emotions).length) notes.push('no animation names matched emotions; map them by hand (emotions.happy = {animation: "..."})');
  return {
    kind: 'spine',
    ...(info.skins.length > 1 ? { skin: info.skins.find((s) => s !== 'default') } : {}),
    idle,
    emotions,
    motions,
    ...(mouth ? { mouth } : {}),
    ...(blink ? { blink: { animation: blink, track: 3, interval: [2.5, 5.5] as [number, number] } } : {}),
    notes,
  };
}

interface Live2DCatalog {
  expressions: { name: string; params: { id: string; value: number; blend?: string }[] }[];
  motions: Record<string, { index: number; file: string }[]>;
  lipSyncIds: string[];
}

/** Score a Live2D expression by what it does to standard parameters (works when names are opaque like F03). */
export function classifyExpression(params: { id: string; value: number; blend?: string }[]): { emotion: Emotion; score: number } {
  const v = (re: RegExp) => { const p = params.filter((x) => re.test(x.id)); return p.length ? p.reduce((s, x) => s + x.value, 0) / p.length : 0; };
  const eyeSmile = v(/EyeL?R?Smile|EYE_.*SMILE/i);
  const eyeOpen = v(/Eye[LR]Open|EYE_[LR]_OPEN/i);
  const mouthForm = v(/MouthForm|MOUTH_FORM/i);
  const mouthOpen = v(/MouthOpen|MOUTH_OPEN/i);
  const browY = v(/Brow[LR]Y|BROW_[LR]_Y/i);
  const browAngle = v(/Brow[LR]Angle|BROW_[LR]_ANGLE/i);
  const browForm = v(/Brow[LR]Form|BROW_[LR]_FORM/i);
  const cheek = v(/Cheek|Tere|Blush|CHEEK/i);
  const tear = v(/Tear|TEAR/i);
  const s: Record<Emotion, number> = { neutral: 0.4, happy: 0, sad: 0, angry: 0, surprised: 0, embarrassed: 0, thinking: 0 };
  s.happy += 2 * Math.max(0, eyeSmile) + Math.max(0, mouthForm) + 0.3 * Math.max(0, cheek);
  s.sad += 2 * Math.max(0, tear) + Math.max(0, -mouthForm) * 0.8 + Math.max(0, browAngle) * 0.6 + Math.max(0, -browY) * 0.4;
  s.angry += Math.max(0, -browAngle) * 1.5 + Math.max(0, -browForm) * 0.8 + Math.max(0, -mouthForm) * 0.4;
  s.surprised += Math.max(0, eyeOpen - 1) * 3 + Math.max(0, mouthOpen) * 0.8 + Math.max(0, browY) * 1.2;
  s.embarrassed += 2 * Math.max(0, cheek);
  let best: Emotion = 'neutral';
  for (const e of EMOTIONS) if (s[e] > s[best]) best = e;
  return { emotion: best, score: +s[best].toFixed(2) };
}

/** Propose a mapping for a Live2D model from its expressions, motion groups and parameters. */
export function proposeLive2DMapping(cat: Live2DCatalog, paramIds: string[]): Mapping {
  const notes: string[] = [];
  const has = (id: string) => paramIds.includes(id);
  const openParam = cat.lipSyncIds[0] || ['ParamMouthOpenY', 'PARAM_MOUTH_OPEN_Y'].find(has) || paramIds.find((p) => /mouth.*open/i.test(p));
  const formParam = ['ParamMouthForm', 'PARAM_MOUTH_FORM'].find(has);
  const emotions: Partial<Record<Emotion, Action>> = {};
  const best: Partial<Record<Emotion, number>> = {};
  for (const ex of cat.expressions) {
    let emo: Emotion | null = null, score = 0;
    for (const [e, re] of Object.entries(KEYWORDS)) if (re.test(ex.name)) { emo = e as Emotion; score = 5; break; }
    if (!emo) { const c = classifyExpression(ex.params); emo = c.emotion; score = c.score; }
    if (emo === 'neutral') { if (!emotions.neutral) emotions.neutral = { expression: ex.name }; continue; }
    if (score > (best[emo] ?? 0.5)) { best[emo] = score; emotions[emo] = { expression: ex.name }; }
  }
  if (!emotions.neutral) emotions.neutral = { expression: null };
  const motions: Record<string, Action> = {};
  for (const [g, list] of Object.entries(cat.motions)) {
    if (/^idle$/i.test(g)) continue;
    list.forEach((m) => { motions[list.length > 1 ? `${g}:${m.index}` : g] = { motion: { group: g, index: m.index } }; });
    for (const [e, re] of Object.entries(KEYWORDS)) {
      const ee = e as Emotion;
      if (re.test(g) && emotions[ee] && !emotions[ee]!.motion) emotions[ee]!.motion = { group: g, index: 0 };
    }
  }
  if (!openParam) notes.push('no mouth-open parameter found: lip sync is off until you set mouth.openParam');
  if (cat.expressions.length) notes.push('expressions were classified from their parameter changes; check the picks with render_still');
  return {
    kind: 'live2d',
    emotions,
    motions,
    ...(openParam ? { mouth: { mode: 'parameter' as const, openParam, ...(formParam ? { formParam } : {}), gain: 1 } } : {}),
    notes,
  };
}

// One test per rule. Run after `npm run build` (tests import dist/).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeEmotion } from '../dist/emotion.js';
import { attackRelease, mouthFromPcm, syllables } from '../dist/lipsync.js';
import { parseSrt, timeScript } from '../dist/script.js';
import { skelBinaryVersion } from '../dist/model.js';
import { proposeSpineMapping, classifyExpression } from '../dist/mapping.js';
import { orderedSink } from '../dist/encode.js';
import { SPINE_RUNTIMES } from '../dist/runtimes.js';
import { readFileSync } from 'node:fs';

test('lexicon tags KR / JP / EN lines', () => {
  assert.equal(analyzeEmotion('오늘 정말 기뻐').emotion, 'happy');
  assert.equal(analyzeEmotion('ひとりで寂しいな').emotion, 'sad');
  assert.equal(analyzeEmotion('I hate this so much').emotion, 'angry');
});

test('caller emotion overrides the lexicon', () => {
  const r = analyzeEmotion('좋아!', { override: 'sad' });
  assert.equal(r.emotion, 'sad');
  assert.equal(r.source, 'caller');
});

test('punctuation decides when no words match', () => {
  const r = analyzeEmotion('Is that so?!');
  assert.equal(r.emotion, 'surprised');
  assert.equal(r.source, 'punctuation');
});

test('negated happy words count as sad', () => {
  assert.equal(analyzeEmotion('별로 안 좋아').emotion, 'sad');
  assert.equal(analyzeEmotion('I am not happy').emotion, 'sad');
});

test('mouth envelope opens fast and closes slower', () => {
  const y = attackRelease([0, 1, 1, 1, 0, 0], 30, 0.02, 0.12);
  assert.ok(y[1] > 0.7, 'attack');
  assert.ok(y[4] > 0.5 && y[5] < y[4], 'release decays gradually');
});

test('audio drives the mouth: voiced part opens, silence closes', () => {
  const sr = 16000;
  const pcm = new Float32Array(sr);
  for (let i = 0; i < sr / 2; i++) pcm[i] = 0.4 * Math.sin((2 * Math.PI * 220 * i) / sr);
  const m = mouthFromPcm(pcm, { fps: 30, sr, leadMs: 0 });
  assert.ok(m.open[7] > 0.5, 'open while voiced');
  assert.ok(m.open[28] < 0.05, 'closed in silence');
});

test('audio vowels are judged against the clip itself, not fixed band thresholds', () => {
  // the whole clip is low-band heavy (fixed cut-offs called every frame "u"); the brighter half must still read as "a"
  const sr = 16000;
  const pcm = new Float32Array(sr);
  for (let i = 0; i < sr; i++) {
    const t = i / sr;
    pcm[i] = 0.4 * Math.sin(2 * Math.PI * 330 * t) + (i >= sr / 2 ? 0.15 * Math.sin(2 * Math.PI * 1100 * t) : 0);
  }
  const m = mouthFromPcm(pcm, { fps: 30, sr, leadMs: 0 });
  assert.ok(m.vowel.slice(16).filter((v) => v === 'a').length >= 8, 'brighter half reads as open "a"');
  assert.ok(!m.vowel.slice(0, 15).includes('a'), 'darker half does not');
});

test('text vowels come from hangul jamo and kana rows', () => {
  assert.deepEqual(syllables('바보', 'ko').map((s) => s.vowel), ['a', 'o']);
  assert.deepEqual(syllables('かきく', 'ja').map((s) => s.vowel), ['a', 'i', 'u']);
});

test('SRT cues become timed lines', () => {
  const cues = parseSrt('1\n00:00:01,000 --> 00:00:02,500\n<i>안녕</i>\n\n2\n00:00:03,000 --> 00:00:04,000\nbye\n');
  assert.deepEqual(cues, [{ start: 1, end: 2.5, text: '안녕' }, { start: 3, end: 4, text: 'bye' }]);
});

test('lines without start follow each other with the gap', async () => {
  const ts = await timeScript({ lines: [{ text: 'a', duration: 1 }, { text: 'b', duration: 1 }, { text: 'c', start: 10, duration: 1 }], gap: 0.5, lead_in: 0.2 });
  assert.deepEqual(ts.lines.map((l) => [l.start, l.end]), [[0.2, 1.2], [1.7, 2.7], [10, 11]]);
});

test('Spine binary version is read from 3.x and 4.x headers', () => {
  const str = (s) => [s.length + 1, ...Buffer.from(s)];
  assert.equal(skelBinaryVersion(Uint8Array.from([...str('hashhashhash'), ...str('3.8.99')])), '3.8.99');
  assert.equal(skelBinaryVersion(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, ...str('4.2.22')])), '4.2.22');
});

test('memorial-lobby-style Talk_xx_M / Talk_xx_A names map to idle, mouth track and gestures', () => {
  const m = proposeSpineMapping({
    animations: ['Idle_01', 'Talk_01_A', 'Talk_01_M', 'Smile_01'].map((name) => ({ name, duration: 1 })),
    slots: [], bones: [], skins: ['default'],
  });
  assert.equal(m.idle, 'Idle_01');
  assert.deepEqual(m.mouth, { mode: 'animation', animation: 'Talk_01_M', track: 4, style: 'alpha' });
  assert.ok(m.motions.Talk_01_A);
  assert.equal(m.emotions.happy.animation, 'Smile_01');
});

test('Live2D expressions are classified by the parameters they move', () => {
  assert.equal(classifyExpression([{ id: 'ParamEyeLSmile', value: 1 }, { id: 'ParamEyeRSmile', value: 1 }]).emotion, 'happy');
});

test('frames reach the encoder in index order', async () => {
  const got = [];
  const s = orderedSink(0, async (b) => { got.push(b[0]); });
  await Promise.all([s.push(Buffer.from([2]), 2), s.push(Buffer.from([0]), 0), s.push(Buffer.from([1]), 1)]);
  assert.deepEqual(got, [0, 1, 2]);
});

test('npx_spine_42_rig_got_43_runtime', () => {
  // npx ignores package-lock.json, so a caret alias (spine-webgl-42 -> ^4.2.121) installed 4.3.x and 4.0-4.2 rigs failed to load
  const deps = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).dependencies;
  for (const [key, rt] of Object.entries(SPINE_RUNTIMES)) {
    if (!rt.npm) continue;
    const range = deps[rt.npm].replace('npm:@esotericsoftware/spine-webgl@', '');
    const k = key.replace('.', '\\.');
    assert.match(range, new RegExp(`^(~${k}\\.\\d+|${k}\\.(\\d+|x))$`), `${rt.npm} must stay on Spine ${key}`);
  }
});

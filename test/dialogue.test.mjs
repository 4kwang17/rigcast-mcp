// render_dialogue: one test per listener rule, plus one in-process MCP call. Run after `npm run build`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listenerReactions, separateBlinks, dialogueSrt, spaceTurns } from '../dist/reactions.js';

const turn = (index, speaker, text, start, end, emotion = 'neutral', intensity = 0.3, extra = {}) =>
  ({ index, speaker, text, lang: 'ko', start, end, emotion, intensity, ...extra });

test('listener mirrors a strong partner emotion 0.3 s into the line and lets go 0.5 s after it', () => {
  const turns = [
    turn(0, 'a', '안녕', 0.4, 2.0, 'happy', 0.8),
    turn(1, 'b', '헐', 2.4, 3.4, 'surprised', 0.7), // mirrored, then released: a's face is not decided again within 1 s
    turn(2, 'b', '그래', 6.0, 7.0, 'happy', 0.5),    // below 0.6: attentive neutral, not mirrored
  ];
  const got = listenerReactions(turns, 'a', { nod: null }).map((r) => [r.t, r.emotion, r.intensity, r.rule]);
  assert.deepEqual(got, [[2.7, 'surprised', 0.6, 'contagion'], [3.9, 'neutral', 0.3, 'release'], [6.3, 'neutral', 0.3, 'attentive']]);
});

test('short_partner_line_mirror_never_released: a line shorter than the 0.3 s latency still lets go', () => {
  // "헐!" lasts 0.2 s, so the mirrored surprise shows at 2.7 s, after the line ended. The release rule read the
  // face at the line end (still neutral) and skipped, leaving a surprised until its own line 9 s later.
  const turns = [turn(0, 'a', '안녕', 0.4, 2.0), turn(1, 'b', '헐!', 2.4, 2.6, 'surprised', 0.8), turn(2, 'a', '그치?', 12, 13)];
  const got = listenerReactions(turns, 'a', { nod: null }).map((r) => [r.t, r.emotion, r.rule]);
  assert.deepEqual(got, [[2.7, 'surprised', 'contagion'], [3.1, 'neutral', 'release']]);
});

test('listener nods at sentence ends and audio pauses, at least 1.2 s apart', () => {
  const sr = 16000;
  const pcm = new Float32Array(sr * 2); // voiced, 0.5 s of silence at 1.0 s, voiced again
  for (let i = 0; i < pcm.length; i++) { const t = i / sr; if (t < 1 || t >= 1.5) pcm[i] = 0.3 * Math.sin(2 * Math.PI * 200 * t); }
  const turns = [
    // sentence ends by syllable position over 3 s: 0.432 (좋아.), 0.928 (응! too close to the first), 2.72 (그래?)
    turn(0, 'b', '좋아. 응! 그런데 정말 그래?', 1, 4),
    turn(1, 'b', '그래서 말이지 있잖아', 6, 8, 'neutral', 0.3, { pcm, sr }),
  ];
  const nods = listenerReactions(turns, 'a').filter((r) => r.kind === 'motion').map((r) => [r.t, r.motion, r.rule]);
  assert.deepEqual(nods, [[1.432, 'nod', 'aizuchi-punctuation'], [3.72, 'nod', 'aizuchi-punctuation'], [7, 'nod', 'aizuchi-pause']]);
});

test('colliding blink onsets: the listening host moves its blink 6 frames clear', () => {
  const same = [25, 91, 210];
  const b = separateBlinks(same, same, () => true, 900);  // host b is listening: b moves, ties go later
  assert.deepEqual([b.a, b.b], [same, [31, 97, 216]]);
  const a = separateBlinks(same, same, () => false, 900); // host a is listening: a moves
  assert.deepEqual([a.a, a.b], [[31, 97, 216], same]);
});

test('dialogue SRT: one speaker-labelled cue per line with comma-millisecond times', () => {
  const srt = dialogueSrt([
    { speaker: '큐', text: '안녕!', start: 0, end: 1.5 },
    { speaker: 'タリー', text: 'こんにちは。', start: 1.5, end: 3.25 },
    { speaker: 'Kyu', text: 'bye', start: 3.6, end: 4.0004 },
  ]);
  assert.equal(srt, '1\n00:00:00,000 --> 00:00:01,500\n큐: 안녕!\n\n'
    + '2\n00:00:01,500 --> 00:00:03,250\nタリー: こんにちは。\n\n'
    + '3\n00:00:03,600 --> 00:00:04,000\nKyu: bye\n');
});

test('adjacent_turns_bleed_mouth_one_frame: a change of speaker keeps one quiet frame', () => {
  // line 1 covers frames 13..61 (start 0.42 s, 49 frames); with gap 0 line 2 started on frame 61 and the first
  // host's mouth was still open there (0.19 on the Raon demo lines). Line 2 and the line timed after it move to
  // frame 62; an explicit start is never moved, only reported.
  const r = spaceTurns([
    { speaker: 'a', start: 0.42, end: 2.03, explicit: true, frames: 49 },
    { speaker: 'b', start: 2.03, end: 3.03, explicit: false, frames: 30 },
    { speaker: 'b', start: 3.03, end: 4, explicit: false, frames: 30 },
    { speaker: 'a', start: 4, end: 5, explicit: true, frames: 30 },
  ], 30);
  assert.deepEqual(r.map((x) => x.start), [0.42, 2.067, 3.067, 4]);
  assert.equal(r.warnings.length, 1);
});

test('render_dialogue over MCP: a built-in Spine host and the licence-free Kyu PSD (make_sample_rig kind "psd") in one transparent clip', { timeout: 300_000, skip: process.env.RIGCAST_SKIP_RENDER_TESTS === '1' && 'RIGCAST_SKIP_RENDER_TESTS=1 (needs Chrome and ffmpeg)' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rigcast-duet-'));
  process.env.RIGCAST_CACHE_DIR = join(dir, 'cache'); // built-in hosts are drawn here on first use
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const { createServer } = await import('../dist/server.js');
  const server = createServer(); // registers render_dialogue with the other tools
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'rigcast-duet-test', version: '0.0.0' });
  await server.connect(st);
  await client.connect(ct);
  try {
    const sample = await client.callTool({ name: 'make_sample_rig', arguments: { out_dir: join(dir, 'kyu-psd'), kind: 'psd' } });
    assert.ok(!sample.isError, sample.content?.[0]?.text);
    const psd = JSON.parse(sample.content[0].text).model;
    const res = await client.callTool({
      name: 'render_dialogue',
      arguments: {
        cast: [{ id: 'kyu', model: 'builtin:kyu' }, { id: 'tally', model: psd }],
        script: { lines: [{ speaker: 'kyu', text: '안녕! 반가워.', duration: 1 }, { speaker: 'tally', text: '헐, 진짜?', duration: 1 }], lead_in: 0.1, tail: 0.3 },
        width: 360, height: 480, formats: ['webm'], out_dir: dir, name: 'duet',
      },
    });
    assert.ok(!res.isError, res.content?.[0]?.text);
    const out = JSON.parse(res.content[0].text);
    assert.equal(res.content[1]?.type, 'image');
    assert.deepEqual(out.cast.map((c) => c.kind), ['spine', 'livliv']);
    const v = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-show_streams', '-of', 'json', out.outputs.webm]).toString()).streams[0];
    assert.equal(v.codec_name, 'vp9');
    assert.deepEqual([v.width, v.height], [360, 480]);
    assert.equal(v.tags?.alpha_mode ?? v.tags?.ALPHA_MODE, '1');
    assert.equal(Number(v.nb_read_frames), out.frames);
    assert.match(readFileSync(out.outputs.srt, 'utf8'), /^1\n00:00:00,100 --> 00:00:01,100\nkyu: 안녕! 반가워\.\n\n2\n/);
    const tl = JSON.parse(readFileSync(out.outputs.timeline, 'utf8'));
    assert.deepEqual(tl.lines.map((l) => l.speaker), ['kyu', 'tally']);
    assert.ok(tl.reactions.some((r) => r.host === 'kyu' && r.rule === 'contagion' && r.emotion === 'surprised'));
  } finally {
    await client.close();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

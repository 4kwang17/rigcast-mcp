// First-try regressions: one test per bug, named after it. Run after `npm run build`.
// The stdio tests need Chrome (or Playwright's Chromium) and ffmpeg/ffprobe on PATH.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mouthFromPcm } from '../dist/lipsync.js';
import { inputPath, outputPath } from '../dist/paths.js';
import { inputStamps } from '../dist/jobs.js';
import { timeScript } from '../dist/script.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const kyu = join(root, 'examples', 'kyu', 'kyu.json');
const posix = process.platform !== 'win32';
const NO_RENDER = process.env.RIGCAST_SKIP_RENDER_TESTS === '1' && 'RIGCAST_SKIP_RENDER_TESTS=1 (needs Chrome and ffmpeg)';

async function server({ cwd, env } = {}) {
  const client = new Client({ name: 'rigcast-first-try', version: '0.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, 'dist', 'cli.js')], cwd, env: { ...process.env, ...env }, stderr: 'pipe' });
  let log = '';
  transport.stderr?.on('data', (d) => { log += d; });
  await client.connect(transport);
  client.log = () => log;
  return client;
}
const json = (r) => JSON.parse(r.content[0].text);
const tiny = (extra = {}) => ({ model: kyu, preset: 'wipe-tile', width: 360, height: 480, script: { lines: [{ text: '안녕! 반가워!', duration: 1 }], lead_in: 0.1, tail: 0.2 }, ...extra });
const videoStream = (file, count = false) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', ...(count ? ['-count_frames'] : []), '-show_streams', '-of', 'json', file]).toString()).streams;

test('missing_ffmpeg_fails_fast', { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rigcast-ff-'));
  const c = await server({ env: { RIGCAST_FFMPEG: join(dir, 'no-such-ffmpeg') } });
  try {
    const t0 = Date.now();
    const r = await c.callTool({ name: 'render_clip', arguments: tiny({ out_dir: dir, formats: ['webm'] }) });
    assert.ok(r.isError);
    assert.match(r.content[0].text, /brew install ffmpeg/);
    assert.match(r.content[0].text, /winget install/);
    assert.match(r.content[0].text, /apt install ffmpeg/);
    assert.ok(Date.now() - t0 <= 3000, `took ${Date.now() - t0} ms`);
  } finally { await c.close(); }
  if (!posix) return rmSync(dir, { recursive: true, force: true });
  // an ffmpeg that dies mid-stream: write() used to wait for a 'drain' that never comes
  const stub = join(dir, 'ffmpeg-crash.sh');
  writeFileSync(stub, '#!/bin/sh\nfor a in "$@"; do if [ "$a" = "pipe:0" ]; then head -c 200000 >/dev/null; echo "stub: simulated crash" >&2; exit 1; fi; done\nexec ffmpeg "$@"\n');
  chmodSync(stub, 0o755);
  const c2 = await server({ env: { RIGCAST_FFMPEG: stub } });
  try {
    const t0 = Date.now();
    const r = await c2.callTool({ name: 'render_clip', arguments: tiny({ out_dir: dir, formats: ['webm'], width: 720, height: 960, script: { lines: [{ text: '안녕!', duration: 3 }] } }) });
    assert.ok(r.isError);
    assert.match(r.content[0].text, /simulated crash/);
    assert.ok(Date.now() - t0 <= 5000, `took ${Date.now() - t0} ms`);
  } finally { await c2.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('tilde_path_written_to_cwd', { timeout: 120_000, skip: (!posix && 'needs a POSIX root cwd') || NO_RENDER }, async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'rigcast-home-')));
  // server started in '/', as desktop hosts do; RIGCAST_OUT_DIR arrives with a literal '~' (no shell in between)
  const c = await server({ cwd: '/', env: { HOME: home, RIGCAST_OUT_DIR: '~/renders' } });
  try {
    const rig = await c.callTool({ name: 'make_sample_rig', arguments: { out_dir: '~/kyu' } });
    assert.ok(!rig.isError, rig.content[0].text);
    assert.ok(existsSync(join(home, 'kyu', 'kyu.json')));
    const r = await c.callTool({ name: 'render_clip', arguments: { ...tiny({ formats: ['webm'], name: 'tilde' }), model: '~/kyu/kyu.json', out_dir: 'clips' } });
    assert.ok(!r.isError, r.content[0].text);
    assert.equal(json(r).outputs.webm, join(home, 'renders', 'clips', 'tilde.webm'));
    const miss = await c.callTool({ name: 'render_clip', arguments: { ...tiny(), model: 'nope/kyu.json' } });
    assert.ok(miss.isError);
    assert.ok(miss.content[0].text.includes('/nope/kyu.json'), miss.content[0].text);
  } finally { await c.close(); }
  // control: from a writable project folder, relative paths keep resolving against it
  const proj = join(home, 'project');
  mkdirSync(join(proj, 'kyu'), { recursive: true });
  writeFileSync(join(proj, 'kyu', 'kyu.json'), '{}');
  assert.equal(outputPath('renders', { cwd: proj }), join(proj, 'renders'));
  assert.equal(inputPath('kyu/kyu.json', 'model', { cwd: proj }), join(proj, 'kyu', 'kyu.json'));
  rmSync(home, { recursive: true, force: true });
});

test('video_background_crashes_preview', { timeout: 120_000, skip: NO_RENDER }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rigcast-bg-'));
  const bg = join(dir, 'bg.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=25:d=0.6', '-f', 'lavfi', '-i', 'sine=f=440:d=0.6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', bg]);
  const c = await server();
  try {
    const r = await c.callTool({ name: 'render_clip', arguments: tiny({ out_dir: dir, formats: ['preview'], background: bg }) });
    assert.ok(!r.isError, r.content[0].text);
    const out = json(r);
    const streams = videoStream(out.outputs.preview, true);
    assert.equal(Number(streams.find((s) => s.codec_type === 'video').nb_read_frames), out.frames); // looped past the 0.6 s source
    assert.equal(streams.filter((s) => s.codec_type === 'audio').length, 0); // the background's audio is not mixed
    const miss = await c.callTool({ name: 'render_clip', arguments: tiny({ out_dir: dir, formats: ['preview'], background: join(dir, 'missing.png') }) });
    assert.ok(miss.isError);
    assert.ok(miss.content[0].text.includes(join(dir, 'missing.png')), miss.content[0].text);
  } finally { await c.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('sdk_default_timeout_kills_long_render', { timeout: 180_000, skip: NO_RENDER }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rigcast-job-'));
  const c = await server();
  try {
    const args = tiny({ out_dir: dir, formats: ['webm'], width: 720, height: 960, name: 'job', script: { lines: [{ text: '안녕! 오늘은 조금 길게 말해 볼게.', duration: 3 }] } });
    const first = json(await c.callTool({ name: 'render_clip', arguments: { ...args, wait_s: 1 } }));
    assert.equal(first.status, 'running');
    assert.ok(first.job_id);
    let r = first;
    while (r.status === 'running') r = json(await c.callTool({ name: 'render_status', arguments: { job_id: first.job_id, wait_s: 10 } }));
    assert.deepEqual(Object.keys(r).sort(), ['duration', 'fps', 'frames', 'gpu', 'lines', 'model', 'outputs', 'placement', 'render_seconds', 'size', 'warnings']);
    const v = videoStream(r.outputs.webm).find((s) => s.codec_type === 'video');
    assert.equal(v.codec_name, 'vp9');
    assert.equal(v.tags?.alpha_mode ?? v.tags?.ALPHA_MODE, '1');
  } finally { await c.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('retry_after_timeout_attaches', { timeout: 180_000, skip: NO_RENDER }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rigcast-retry-'));
  const c = await server();
  try {
    const args = tiny({ out_dir: dir, formats: ['webm'], width: 720, height: 960, name: 'retry', wait_s: 600, script: { lines: [{ text: '클라이언트가 먼저 포기해도 렌더는 이어져.', duration: 4 }] } });
    await assert.rejects(c.callTool({ name: 'render_clip', arguments: args }, undefined, { timeout: 2000 }), (e) => e.code === -32001);
    const again = json(await c.callTool({ name: 'render_clip', arguments: args }, undefined, { timeout: 2000 }));
    assert.equal(again.status, 'running');
    let r = again;
    while (r.status === 'running') r = json(await c.callTool({ name: 'render_status', arguments: { job_id: again.job_id } }, undefined, { timeout: 2000 }));
    assert.ok(existsSync(r.outputs.webm));
    assert.equal(c.log().match(/starting headless Chrome/g).length, 1);
    assert.equal(c.log().match(/job \S+ started/g).length, 1);
  } finally { await c.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('rank_vowels_relabel_steady_vowel', () => {
  // impulse train through F1..F4 resonators; textbook Japanese vowel formants
  const SR = 48000, F = { a: [750, 1200, 2600], i: [280, 2250, 2900], u: [330, 1300, 2300], e: [470, 1950, 2600], o: [480, 850, 2500] };
  const synth = (vowels, sec) => {
    const n = Math.round(vowels.length * sec * SR), pcm = new Float32Array(n), ys = [[0, 0], [0, 0], [0, 0], [0, 0]];
    let ph = 0;
    for (let k = 0; k < n; k++) {
      const fr = [...F[vowels[Math.min(vowels.length - 1, Math.floor(k / (sec * SR)))]], 3500];
      ph += 150 / SR;
      let y = ph >= 1 ? 1 : 0;
      if (ph >= 1) ph -= 1;
      fr.forEach((f, r) => {
        const bw = [70, 100, 140, 200][r], C = -Math.exp(-2 * Math.PI * bw / SR), B = 2 * Math.exp(-Math.PI * bw / SR) * Math.cos(2 * Math.PI * f / SR);
        const v = (1 - B - C) * y + B * ys[r][0] + C * ys[r][1]; ys[r][1] = ys[r][0]; ys[r][0] = v; y = v;
      });
      pcm[k] = y;
    }
    const peak = pcm.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    return pcm.map((v) => (v / peak) * 0.5);
  };
  const steady = mouthFromPcm(synth(['a'], 1.6), { fps: 30, sr: SR, leadMs: 0, text: 'ああああ', lang: 'ja' }).vowel.filter(Boolean);
  assert.ok(steady.filter((v) => v === 'a').length / steady.length >= 0.9, steady.join(''));
  const seq = mouthFromPcm(synth(['a', 'i', 'u', 'e', 'o'], 0.4), { fps: 30, sr: SR, leadMs: 0, text: 'あいうえお', lang: 'ja' }).vowel;
  const truth = Array.from({ length: 60 }, (_, f) => 'aiueo'[Math.floor(f / 12)]);
  assert.ok(truth.filter((v, f) => seq[f] === v).length / 60 >= 0.8, seq.join(','));
});

test('missing_srt_path_read_as_srt_text', async () => {
  await assert.rejects(timeScript({ srt: '/no/such/captions.srt' }), /srt file not found: \/no\/such\/captions\.srt/);
});

test('outputs_in_model_folder_break_attach', () => {
  // a render whose out_dir is the model's folder must not change its own job key, or a retry starts a second render
  const dir = mkdtempSync(join(tmpdir(), 'rigcast-stamps-'));
  for (const f of ['kyu.json', 'kyu.atlas', 'kyu.png', 'kyu.rigcast.json']) writeFileSync(join(dir, f), f);
  const before = JSON.stringify(inputStamps([], join(dir, 'kyu.json')));
  for (const f of ['clip.webm', 'clip.mov', 'clip.preview.mp4', 'clip.wav', 'clip.timeline.json', 'still.preview.png', 'still.thumb.png']) writeFileSync(join(dir, f), 'x');
  mkdirSync(join(dir, 'clip_frames'));
  assert.equal(JSON.stringify(inputStamps([], join(dir, 'kyu.json'))), before);
  utimesSync(join(dir, 'kyu.png'), new Date(), new Date(Date.now() + 5000)); // an edited texture is a new job
  assert.notEqual(JSON.stringify(inputStamps([], join(dir, 'kyu.json'))), before);
  rmSync(dir, { recursive: true, force: true });
});

test('ffprobe_required_for_backgrounds', () => {
  // rigcast never ran ffprobe at render time; the preflight and the background check must not start needing it
  const dir = mkdtempSync(join(tmpdir(), 'rigcast-noprobe-'));
  const png = join(dir, 'bg.png'), gif = join(dir, 'bg.gif');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=64x48', '-frames:v', '1', png]);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=64x48:r=10:d=0.3', gif]);
  const code = `const m = await import(${JSON.stringify(join(root, 'dist', 'encode.js'))}); await m.ensureFfmpeg();`
    + `console.log(m.classifyBackground(${JSON.stringify(png)}).kind, m.classifyBackground(${JSON.stringify(gif)}).kind)`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, RIGCAST_FFPROBE: join(dir, 'no-such-ffprobe') } }).toString().trim();
  assert.equal(out, 'image video');
  rmSync(dir, { recursive: true, force: true });
});

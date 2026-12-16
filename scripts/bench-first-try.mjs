#!/usr/bin/env node
// Measurements behind docs/features/first-try.md. Drives a rigcast checkout's stdio server with the official SDK
// client (or its dist/ modules), so it also runs against older checkouts (e.g. an export of 31ae029) to reproduce
// the baseline numbers.
//
//   node scripts/bench-first-try.mjs scenarios <checkout> <work dir>   missing ffmpeg, crashing ffmpeg, '~' paths,
//                                                                       video / GIF / missing backgrounds
//   node scripts/bench-first-try.mjs long <checkout> <work dir> <voice dir>
//                                       8 voiced lines (BENCH_LINES) at 1080x1920, default 60 s request timeout,
//                                       progressToken, render_status polling when the server has it (voice dir: line1..4.wav)
//   node scripts/bench-first-try.mjs retry <checkout> <work dir>     5 s client timeout, then the identical call
//   node scripts/bench-first-try.mjs queue <checkout> <work dir>     two different renders at once (wait_s 0)
//   node scripts/bench-first-try.mjs vowels <checkout>               synthetic vowel accuracy, without / with text
//   node scripts/bench-first-try.mjs raon <checkout> <base checkout> <voice dir>
//                                       vowel label shares on the 4 hero lines, base vs this checkout (no accuracy claim),
//                                       and the hero frames whose mouth vowel label changes
//   node scripts/bench-first-try.mjs hero <checkout> <work dir> <voice dir> [png|nomouth]
//                                       the README hero render (scripts/make-demo.mjs step 2 arguments): wall time,
//                                       load, frames, emotions and per-frame md5 of the libvpx-decoded RGBA WebM;
//                                       png / nomouth write a lossless PNG sequence instead (nomouth hides the mouth slot)
//   node scripts/bench-first-try.mjs framediff <A> <B> [<no-mouth frames> | x0,y0,x1,y1]
//                                       pixels that differ between two renders of the hero (PNG frame folders or .webm);
//                                       with a no-mouth PNG render, also the mouth footprint and the character bbox;
//                                       with a rect, the size of the differences outside it
//   node scripts/bench-first-try.mjs npxstart <tgz> <npm cache dir> [doctor]
//                                       (run from a checkout with node_modules) seconds from `npx -y` to tools/list;
//                                       an empty cache dir is a first launch; "doctor" runs `rigcast-mcp doctor` first
//
// The checkout needs `npm ci` and a built dist/. Needs ffmpeg, ffprobe and Chrome. Prints JSON.
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [cmd, rootArg, workArg, voiceArg, modeArg] = process.argv.slice(2);
if (!cmd || !rootArg) { console.error('usage: bench-first-try.mjs scenarios|long|retry|queue|vowels|raon|hero|framediff|npxstart <checkout> [work dir] [voice dir]'); process.exit(2); }
const root = resolve(rootArg);
const need = (x, what) => { if (!x) { console.error(`${cmd}: missing ${what}`); process.exit(2); } return x; };
const work = ['scenarios', 'long', 'retry', 'queue', 'hero'].includes(cmd) ? resolve(need(workArg, 'work dir')) : null;
if (work) mkdirSync(work, { recursive: true });
const kyu = join(root, 'examples', 'kyu', 'kyu.json');

async function connect({ cwd, env } = {}) {
  const sdk = join(root, 'node_modules', '@modelcontextprotocol', 'sdk', 'dist', 'esm');
  const { Client } = await import(pathToFileURL(join(sdk, 'client', 'index.js')).href);
  const { StdioClientTransport } = await import(pathToFileURL(join(sdk, 'client', 'stdio.js')).href);
  const client = new Client({ name: 'rigcast-bench', version: '0.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, 'dist', 'cli.js')], cwd, env: { ...process.env, ...env }, stderr: 'pipe' });
  let log = '';
  transport.stderr?.on('data', (d) => { log += d; });
  await client.connect(transport);
  client.log = () => log;
  client.pid = () => transport.pid;
  return client;
}

/** Watches the server's direct child processes and records every distinct Chrome browser process (pid) it sees. */
function chromeWatch(pid) {
  const seen = new Set();
  const tick = () => {
    try {
      for (const l of execFileSync('ps', ['-o', 'pid=,args=', '--ppid', String(pid)]).toString().split('\n')) {
        const m = /^\s*(\d+)\s+(.*)$/.exec(l);
        if (m && /chrome|chromium|headless_shell/i.test(m[2])) seen.add(m[1]);
      }
    } catch { /* no children right now */ }
  };
  const t = setInterval(tick, 200);
  return { stop: () => { clearInterval(t); tick(); return seen.size; } };
}
const parse = (r) => { try { return JSON.parse(r.content[0].text); } catch { return r.content?.[0]?.text; } };
async function timed(fn) {
  const t = Date.now();
  try { const r = await fn(); return { s: (Date.now() - t) / 1000, isError: !!r.isError, text: String(r.content?.[0]?.text ?? '').slice(0, 300), r }; } catch (e) { return { s: (Date.now() - t) / 1000, error: String(e.message), code: e.code }; }
}
const clean = ({ r, ...x }) => x;
const tiny = (extra = {}) => ({ model: kyu, preset: 'wipe-tile', width: 360, height: 480, out_dir: work, script: { lines: [{ text: '안녕! 반가워!', duration: 1 }], lead_in: 0.1, tail: 0.2 }, ...extra });
const streams = (f) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-show_streams', '-of', 'json', f]).toString()).streams;
const out = {};

if (cmd === 'scenarios') {
  // BENCH_HANG_S: client timeout for the missing-ffmpeg call (default 30); BENCH_ONLY=missing_ffmpeg runs just that one
  let c = await connect({ env: { RIGCAST_FFMPEG: join(work, 'no-such-ffmpeg') } });
  out.missing_ffmpeg = clean(await timed(() => c.callTool({ name: 'render_clip', arguments: tiny({ formats: ['webm'] }) }, undefined, { timeout: Number(process.env.BENCH_HANG_S || 30) * 1000 })));
  await c.close();
}
if (cmd === 'scenarios' && process.env.BENCH_ONLY !== 'missing_ffmpeg') {
  let c;
  const stub = join(work, 'ffmpeg-crash.sh');
  writeFileSync(stub, '#!/bin/sh\nfor a in "$@"; do if [ "$a" = "pipe:0" ]; then head -c 200000 >/dev/null; echo "stub: simulated crash" >&2; exit 1; fi; done\nexec ffmpeg "$@"\n');
  chmodSync(stub, 0o755);
  c = await connect({ env: { RIGCAST_FFMPEG: stub } });
  out.ffmpeg_crash_midstream = clean(await timed(() => c.callTool({ name: 'render_clip', arguments: tiny({ formats: ['webm'], width: 720, height: 960, script: { lines: [{ text: '안녕!', duration: 3 }] } }) }, undefined, { timeout: 30000 })));
  await c.close();
  const home = mkdtempSync(join(work, 'home-'));
  c = await connect({ cwd: '/', env: { HOME: home } });
  out.tilde_from_root = clean(await timed(() => c.callTool({ name: 'make_sample_rig', arguments: { out_dir: '~/kyu' } }, undefined, { timeout: 60000 })));
  out.tilde_from_root.wrote_home_kyu = existsSync(join(home, 'kyu', 'kyu.json'));
  await c.close();
  const proj = mkdtempSync(join(work, 'project-'));
  c = await connect({ cwd: proj, env: { HOME: home } });
  out.tilde_from_project = clean(await timed(() => c.callTool({ name: 'make_sample_rig', arguments: { out_dir: '~/kyu2' } }, undefined, { timeout: 60000 })));
  Object.assign(out.tilde_from_project, { wrote_home_kyu2: existsSync(join(home, 'kyu2', 'kyu.json')), wrote_literal_tilde_dir: existsSync(join(proj, '~')) });
  await c.close();
  c = await connect();
  const mp4 = join(work, 'bg.mp4'), gif = join(work, 'bg.gif');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=25:d=0.6', '-f', 'lavfi', '-i', 'sine=f=440:d=0.6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', mp4]);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=160x120:r=10:d=0.5', gif]);
  for (const [k, bg] of [['video_background_mp4', mp4], ['video_background_gif', gif]]) {
    const t = await timed(() => c.callTool({ name: 'render_clip', arguments: tiny({ formats: ['preview'], background: bg, name: k }) }, undefined, { timeout: 120000 }));
    out[k] = clean(t);
    if (t.r && !t.r.isError) {
      const res = parse(t.r), s = streams(res.outputs.preview);
      Object.assign(out[k], { text: undefined, frames: res.frames, preview_frames: Number(s.find((x) => x.codec_type === 'video').nb_read_frames), preview_audio_streams: s.filter((x) => x.codec_type === 'audio').length });
    }
  }
  const t = await timed(() => c.callTool({ name: 'render_clip', arguments: tiny({ formats: ['preview'], background: join(work, 'missing.png'), name: 'missing_bg' }) }, undefined, { timeout: 120000 }));
  out.missing_background = clean(t);
  if (t.r && !t.r.isError) {
    const px = execFileSync('ffmpeg', ['-v', 'error', '-i', parse(t.r).outputs.preview, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 24 });
    Object.assign(out.missing_background, { text: undefined, corner_pixel: '#' + px.subarray(0, 3).toString('hex') });
  }
  await c.close();
}

if (cmd === 'long') {
  const V = resolve(voiceArg || '.');
  const texts = ['안녕! 나는 큐야. 코드만으로 움직이는 숏츠 진행자!', '헐, 배경이 진짜 투명하다고?', '렌더가 끝나면 나 혼자 남는 거야? 좀 슬프다.', '괜찮아! 편집기에 바로 올리면 되니까!'];
  const count = Number(process.env.BENCH_LINES || 8); // the 4 voice lines repeated
  const lines = Array.from({ length: count }, (_, i) => ({ text: texts[i % 4], audio: join(V, `line${(i % 4) + 1}.wav`) }));
  const args = { model: kyu, preset: 'shorts-bust', formats: ['webm'], out_dir: work, name: `long${count}`, script: { lines, gap: 0.3, lead_in: 0.3, tail: 0.5 } };
  const c = await connect();
  const hasStatus = (await c.listTools()).tools.some((x) => x.name === 'render_status');
  const notes = [];
  const opts = { onprogress: () => notes.push(Date.now()) }; // default 60 s timeout, no resetTimeoutOnProgress
  const t0 = Date.now(), el = () => +((Date.now() - t0) / 1000).toFixed(1), log = [];
  let res = null;
  try {
    let o = parse(await c.callTool({ name: 'render_clip', arguments: args }, undefined, opts));
    log.push({ t: el(), call: 'render_clip', status: o.status ?? 'result', progress: o.progress, eta_s: o.eta_s });
    while (hasStatus && o.status === 'running') {
      o = parse(await c.callTool({ name: 'render_status', arguments: { job_id: o.job_id } }, undefined, opts));
      log.push({ t: el(), call: 'render_status', status: o.status ?? 'result', progress: o.progress, eta_s: o.eta_s });
    }
    res = o;
  } catch (e) { log.push({ t: el(), error: e.message, code: e.code }); }
  const gaps = notes.slice(1).map((n, i) => (n - notes[i]) / 1000);
  Object.assign(out, { wall_s: el(), log, progress_notifications: notes.length, max_gap_s: gaps.length ? Math.max(...gaps) : null });
  if (res?.outputs?.webm) {
    const v = streams(res.outputs.webm).find((x) => x.codec_type === 'video');
    Object.assign(out, { frames: res.frames, duration: res.duration, size: [v.width, v.height], codec: v.codec_name, alpha_mode: v.tags?.alpha_mode ?? v.tags?.ALPHA_MODE, decoded_frames: Number(v.nb_read_frames) });
  }
  await c.close();
}

if (cmd === 'retry') {
  const c = await connect();
  const watch = chromeWatch(c.pid());
  const args = { model: kyu, preset: 'shorts-bust', formats: ['webm'], out_dir: work, name: 'retry', wait_s: 600,
    script: { lines: [{ text: '이번에는 조금 긴 렌더를 돌려서, 클라이언트가 먼저 포기해도 일이 이어지는지 볼 거야.', duration: 5 }], lead_in: 0.2, tail: 0.3 } };
  const t0 = Date.now(), el = () => +((Date.now() - t0) / 1000).toFixed(1), log = [];
  let job = null, r = null;
  for (const call of [1, 2]) {
    try { r = parse(await c.callTool({ name: 'render_clip', arguments: args }, undefined, { timeout: 5000 })); job ??= r.job_id; log.push({ t: el(), call, status: r.status ?? 'result', job_id: r.job_id }); }
    catch (e) { log.push({ t: el(), call, error: e.message, code: e.code }); }
  }
  while (r?.status === 'running') {
    try { r = parse(await c.callTool({ name: 'render_status', arguments: { job_id: job } }, undefined, { timeout: 5000 })); log.push({ t: el(), call: 'render_status', status: r.status ?? 'result', progress: r.progress }); }
    catch (e) { log.push({ t: el(), call: 'render_status', error: e.message }); break; }
  }
  const srv = c.log();
  Object.assign(out, { log, chrome_processes_seen: watch.stop(), chrome_launches_logged: (srv.match(/starting headless Chrome/g) || []).length, jobs_started: (srv.match(/job \S+ started/g) || []).length,
    server_log: srv.split('\n').filter((l) => /job|Chrome|timed out|attached/.test(l)), final_webm: r?.outputs?.webm ?? null });
  await c.close();
}

if (cmd === 'queue') {
  // two different renders started at once with wait_s 0: the second must wait (stage 'queued'); one Chrome at a time
  const c = await connect();
  let most = 0;
  const t = setInterval(() => { try { most = Math.max(most, execFileSync('ps', ['-o', 'args=', '--ppid', String(c.pid())]).toString().split('\n').filter((l) => /chrome|chromium|headless_shell/i.test(l)).length); } catch { /* none */ } }, 150);
  const args = (name) => ({ model: kyu, preset: 'wipe-tile', width: 720, height: 960, formats: ['webm'], out_dir: work, name, wait_s: 0, script: { lines: [{ text: '안녕! 오늘은 조금 길게 말해 볼게.', duration: 3 }] } });
  const a = parse(await c.callTool({ name: 'render_clip', arguments: args('qa') }));
  const b = parse(await c.callTool({ name: 'render_clip', arguments: args('qb') }));
  const finish = async (j) => { let r = j; while (r.status === 'running') r = parse(await c.callTool({ name: 'render_status', arguments: { job_id: j.job_id, wait_s: 20 } })); return r; };
  const [ra, rb] = [await finish(a), await finish(b)];
  clearInterval(t);
  Object.assign(out, { first_answers: { a: a.stage, b: b.stage }, frames: [ra.frames, rb.frames], max_chrome_processes_at_once: most, server_log: c.log().split('\n').filter((l) => /job|Chrome/.test(l)) });
  await c.close();
}

if (cmd === 'vowels') {
  const { mouthFromPcm } = await import(pathToFileURL(join(root, 'dist', 'lipsync.js')).href);
  const SR = 48000;
  const F = { a: [750, 1200, 2600], i: [280, 2250, 2900], u: [330, 1300, 2300], e: [470, 1950, 2600], o: [480, 850, 2500] }; // textbook Japanese, adult male
  // impulse train at f0 (1% vibrato) through four 2-pole resonators (F1..F3 per vowel, F4 3500 Hz); 20 ms formant glides
  const synth = (seq, sec, f0, scale) => {
    const n = Math.round(seq.length * sec * SR), pcm = new Float32Array(n), ys = [[0, 0], [0, 0], [0, 0], [0, 0]];
    let ph = 0;
    for (let k = 0; k < n; k++) {
      const t = k / SR, i = Math.min(seq.length - 1, Math.floor(t / sec));
      let fr = [...F[seq[i]], 3500];
      const into = t - i * sec;
      if (i > 0 && into < 0.02) { const p = [...F[seq[i - 1]], 3500]; fr = fr.map((f, j) => p[j] + (f - p[j]) * (0.5 + 0.5 * into / 0.02)); }
      fr = fr.map((f) => f * scale);
      ph += (f0 * (1 + 0.01 * Math.sin(2 * Math.PI * 5 * t))) / SR;
      let y = 0;
      if (ph >= 1) { ph -= 1; y = 1; }
      fr.forEach((f, r) => {
        const bw = [70, 100, 140, 200][r], C = -Math.exp(-2 * Math.PI * bw / SR), B = 2 * Math.exp(-Math.PI * bw / SR) * Math.cos(2 * Math.PI * f / SR);
        const v = (1 - B - C) * y + B * ys[r][0] + C * ys[r][1]; ys[r][1] = ys[r][0]; ys[r][0] = v; y = v;
      });
      pcm[k] = y * Math.min(1, t / 0.03, (n / SR - t) / 0.03);
    }
    const peak = pcm.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    return pcm.map((v) => (v / peak) * 0.5);
  };
  const score = (seq, sec, f0, scale, text) => {
    const m = mouthFromPcm(synth(seq, sec, f0, scale), { fps: 30, sr: SR, leadMs: 0, ...(text && { text, lang: 'ja' }) });
    const n = Math.round(seq.length * sec * 30);
    let ok = 0; const share = {};
    for (let f = 0; f < n; f++) { const v = m.vowel[f]; share[v] = (share[v] || 0) + 1 / n; if (v === seq[Math.min(seq.length - 1, Math.floor(f / 30 / sec))]) ok++; }
    return { accuracy: +(ok / n).toFixed(3), shares: Object.fromEntries(Object.entries(share).map(([k, v]) => [k, +v.toFixed(3)])) };
  };
  const aiueo = ['a', 'i', 'u', 'e', 'o'];
  for (const [f0, sc] of [[120, 1], [150, 1], [220, 1], [220, 1.15], [260, 1.2]]) {
    out[`aiueo_f0_${f0}_formants_x${sc}`] = { no_text: score(aiueo, 0.4, f0, sc, null).accuracy, text_aiueo: score(aiueo, 0.4, f0, sc, 'あいうえお').accuracy };
  }
  out.oeuia_audio_with_text_aiueo = score(['o', 'e', 'u', 'i', 'a'], 0.4, 150, 1, 'あいうえお').accuracy;
  out.aiueo_audio_with_skewed_text_aaiueo = score(aiueo, 0.4, 150, 1, 'ああいうえお').accuracy; // text says a = 33%, audio has 20%
  out.steady_a = { no_text: score(['a'], 1.6, 150, 1, null).shares, text_aaaa: score(['a'], 1.6, 150, 1, 'ああああ').shares, text_iiii_mismatch: score(['a'], 1.6, 150, 1, 'いいいい').shares };
}
const HERO_TEXTS = ['안녕! 나는 큐야. 코드만으로 움직이는 숏츠 진행자!', '헐, 배경이 진짜 투명하다고?', '렌더가 끝나면 나 혼자 남는 거야? 좀 슬프다.', '괜찮아! 편집기에 바로 올리면 되니까!'];

if (cmd === 'raon') {
  const base = resolve(need(workArg, 'base checkout')), V = resolve(need(voiceArg, 'voice dir'));
  const { timeScript } = await import(pathToFileURL(join(root, 'dist', 'script.js')).href);
  const { vowelShares, mouthFromPcm: v1 } = await import(pathToFileURL(join(root, 'dist', 'lipsync.js')).href);
  const { mouthFromPcm: v0 } = await import(pathToFileURL(join(base, 'dist', 'lipsync.js')).href);
  const ts = await timeScript({ lines: HERO_TEXTS.map((text, i) => ({ text, audio: join(V, `line${i + 1}.wav`) })) });
  const share = (vow) => { const v = vow.filter(Boolean); const o = {}; for (const x of 'aiueo') o[x] = +(v.filter((y) => y === x).length / v.length).toFixed(2); return o; };
  out.lines = [];
  let ms = 0;
  for (const l of ts.lines) {
    const a = v0(l.pcm, { fps: 30, sr: 48000 });
    const t = Date.now();
    const b = v1(l.pcm, { fps: 30, sr: 48000, text: l.text, lang: l.emo.lang });
    ms += Date.now() - t;
    out.lines.push({ line: l.index + 1, voiced_frames: a.vowel.filter(Boolean).length, text_shares: Object.fromEntries(Object.entries(vowelShares(l.text, l.emo.lang)).map(([k, v]) => [k, +v.toFixed(2)])),
      base: share(a.vowel), now: share(b.vowel), frames_relabelled: a.vowel.filter((v, i) => v !== b.vowel[i]).length, open_identical: a.open.every((v, i) => v === b.open[i]) });
  }
  out.labelling_ms_all_lines = ms;
  // the hero clip's mouth track as render_clip builds it, base vs this checkout: which frames change label
  const heroTrack = async (dir) => {
    const { timeScript: tsOf } = await import(pathToFileURL(join(dir, 'dist', 'script.js')).href);
    const { buildTimeline } = await import(pathToFileURL(join(dir, 'dist', 'render.js')).href);
    const map = JSON.parse(readFileSync(join(dir, 'examples', 'kyu', 'kyu.rigcast.json'), 'utf8'));
    const lines = HERO_TEXTS.map((text, i) => ({ text, audio: join(V, `line${i + 1}.wav`), ...(i === 0 && { motion: 'wave' }), ...(i === 3 && { motion: 'nod' }) }));
    return buildTimeline(await tsOf({ lines, gap: 0.3, lead_in: 0.3, tail: 0.5 }), 'spine', map, {}, 30).mouth;
  };
  const [m0, m1] = [await heroTrack(base), await heroTrack(root)];
  out.hero_frames = m1.vowel.length;
  out.hero_vowel_changed_frames = m1.vowel.map((v, f) => (v !== m0.vowel[f] ? f : -1)).filter((f) => f >= 0);
  out.hero_open_identical = m0.open.length === m1.open.length && m0.open.every((v, f) => v === m1.open[f]);
}

if (cmd === 'hero') {
  const V = resolve(need(voiceArg, 'voice dir')), png = modeArg === 'png' || modeArg === 'nomouth';
  const { renderClip } = await import(pathToFileURL(join(root, 'dist', 'render.js')).href);
  const ff = (...a) => execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...a], { stdio: 'inherit' });
  const bg = join(work, 'bg.png');
  if (!png && !existsSync(bg)) {
    const bars = [[150, 470], [300, 340], [450, 560], [600, 270], [750, 410], [900, 200]];
    const barFx = bars.map(([x, h], i) => `drawbox=x=${x - 50}:y=${850 - h}:w=100:h=${h}:color=${i % 2 ? '0xff6b4a' : '0x3fe0b0'}@0.9:t=fill`).join(',');
    ff('-f', 'lavfi', '-i', 'gradients=s=1080x1920:c0=0x1b2440:c1=0x3a2d63:x0=0:y0=0:x1=1080:y1=1920:nb_colors=2',
      '-vf', `drawgrid=w=90:h=90:t=2:c=white@0.05,drawbox=x=60:y=150:w=960:h=740:color=0x0f1428@0.85:t=fill,drawbox=x=60:y=150:w=960:h=740:color=white@0.25:t=4,drawgrid=x=60:y=150:w=960:h=74:t=1:c=white@0.06,${barFx}`,
      '-frames:v', '1', bg);
  }
  const lines = HERO_TEXTS.map((text, i) => ({ text, audio: join(V, `line${i + 1}.wav`), ...(i === 0 && { motion: 'wave' }), ...(i === 3 && { motion: 'nod' }) }));
  const mapping = modeArg === 'nomouth' ? { ...JSON.parse(readFileSync(join(root, 'examples', 'kyu', 'kyu.rigcast.json'), 'utf8')), hideSlots: ['mouth'] } : undefined;
  const loadavg = () => readFileSync('/proc/loadavg', 'utf8').split(' ').slice(0, 3).join(' ');
  const load_before = loadavg(), t0 = Date.now();
  const r = await renderClip({
    model: join(root, 'examples', 'kyu', 'kyu.json'), mapping, preset: 'wipe-right', placement: { height: 0.44 }, script: { lines, gap: 0.3, lead_in: 0.3, tail: 0.5 },
    formats: png ? ['png'] : ['webm', 'preview'], ...(!png && { background: bg }), outDir: work, name: 'demo',
  });
  Object.assign(out, { wall_s: (Date.now() - t0) / 1000, render_seconds: r.render_seconds, load_before, load_after: loadavg(), frames: r.frames, duration: r.duration,
    emotions: r.lines.map((l) => l.emotion), placement: r.placement, gpu: r.gpu });
  writeFileSync(join(work, 'demo.result.json'), JSON.stringify(r, null, 1));
  if (!png) {
    const md5 = execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-c:v', 'libvpx-vp9', '-i', r.outputs.webm, '-map', '0:v', '-pix_fmt', 'rgba', '-f', 'framemd5', '-'], { maxBuffer: 1 << 26 }).toString();
    const sums = md5.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(',').pop().trim());
    writeFileSync(join(work, 'md5.txt'), sums.join('\n') + '\n');
    out.decoded_frames = sums.length;
  } else out.png_dir = r.outputs.png_dir;
}

if (cmd === 'framediff') {
  // A, B: two renders of the same clip, each a PNG frame folder or a .webm (decoded with libvpx-vp9, keeping alpha).
  // Optional C: a PNG frame folder of the same clip with the mouth slot hidden. With lossless A and B, the mouth
  // footprint is every pixel where A or B differs from C, i.e. what the mouth slot draws in either render.
  // instead of C, a rect "x0,y0,x1,y1": how large the A/B differences outside it are (for lossy WebM)
  const rect = /^\d+,\d+,\d+,\d+$/.test(voiceArg || '') ? voiceArg.split(',').map(Number) : null;
  const srcs = [root, resolve(need(workArg, 'B')), ...(voiceArg && !rect ? [resolve(voiceArg)] : [])];
  let outPx = 0, outMax = 0, outSum = 0;
  const W = 1080, H = 1920, FS = W * H * 4;
  const reader = (src) => {
    const input = src.endsWith('.webm') ? ['-c:v', 'libvpx-vp9', '-i', src] : ['-start_number', '0', '-i', join(src, 'frame_%05d.png')];
    const p = spawn('ffmpeg', ['-v', 'error', '-threads', '2', ...input, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { stdio: ['ignore', 'pipe', 'inherit'] });
    let chunks = [], have = 0, ended = false, wake = null;
    p.stdout.on('data', (d) => { chunks.push(d); have += d.length; if (have > FS * 2) p.stdout.pause(); wake?.(); });
    p.stdout.on('end', () => { ended = true; wake?.(); });
    return async () => {
      while (have < FS && !ended) { await new Promise((ok) => { wake = ok; }); wake = null; }
      if (have < FS) { p.kill(); return null; }
      const buf = Buffer.concat(chunks), frame = Buffer.from(buf.subarray(0, FS));
      chunks = [buf.subarray(FS)]; have -= FS;
      if (have < FS * 2) p.stdout.resume();
      return frame;
    };
  };
  const readers = srcs.map(reader);
  const box = () => ({ x0: W, y0: H, x1: -1, y1: -1 });
  const grow = (b, x, y) => { if (x < b.x0) b.x0 = x; if (y < b.y0) b.y0 = y; if (x > b.x1) b.x1 = x; if (y > b.y1) b.y1 = y; };
  const diff = box(), foot = box(), body = box();
  const differing = [];
  let px = 0, n = 0;
  for (;;) {
    const fr = await Promise.all(readers.map((r) => r()));
    if (fr.some((x) => !x)) break;
    const [A, B, C] = fr.map((x) => new Uint32Array(x.buffer, x.byteOffset, W * H));
    for (let p = 0; p < W * H; p++) {
      const ab = A[p] !== B[p];
      if (ab) { px++; grow(diff, p % W, (p / W) | 0); }
      if (ab && rect) {
        const x = p % W, y = (p / W) | 0;
        if (x < rect[0] || y < rect[1] || x > rect[2] || y > rect[3]) {
          outPx++;
          for (let k = 0; k < 32; k += 8) { const d = Math.abs(((A[p] >>> k) & 255) - ((B[p] >>> k) & 255)); outSum += d; if (d > outMax) outMax = d; }
        }
      }
      if (C) {
        if (C[p] >>> 24) grow(body, p % W, (p / W) | 0); // RGBA little-endian: alpha is the top byte
        if (ab || A[p] !== C[p]) grow(foot, p % W, (p / W) | 0);
      }
    }
    if (!fr[0].equals(fr[1])) differing.push(n);
    n++;
  }
  Object.assign(out, { frames: n, frames_differing: differing.length, differing_pixels: px, diff_bbox: diff, differing_frames: differing });
  if (rect) Object.assign(out, { rect, differing_pixels_outside_rect: outPx, max_channel_delta_outside_rect: outMax, mean_channel_delta_outside_rect: outPx ? +(outSum / outPx / 4).toFixed(2) : 0 });
  if (srcs[2]) {
    const inside = diff.x1 < 0 || (diff.x0 >= foot.x0 && diff.y0 >= foot.y0 && diff.x1 <= foot.x1 && diff.y1 <= foot.y1);
    Object.assign(out, { mouth_footprint_bbox: foot, character_bbox: body, diff_inside_footprint: inside });
  }
}

if (cmd === 'npxstart') {
  // seconds from spawning `npx -y --package=<tgz> rigcast-mcp` (cwd '/') to a tools/list answer, with the given npm
  // cache folder (empty = a first launch). With "doctor" as the 4th argument, run `rigcast-mcp doctor` that way first.
  const tgz = root, cache = resolve(need(workArg, 'npm cache dir'));
  const env = { ...process.env, npm_config_cache: cache, npm_config_update_notifier: 'false' };
  if (voiceArg === 'doctor') {
    const t = Date.now();
    execFileSync('npx', ['-y', `--package=${tgz}`, 'rigcast-mcp', 'doctor'], { cwd: '/', env, stdio: ['ignore', 'ignore', 'inherit'] });
    out.doctor_s = (Date.now() - t) / 1000;
  }
  const sdk = join(process.cwd(), 'node_modules', '@modelcontextprotocol', 'sdk', 'dist', 'esm');
  const { Client } = await import(pathToFileURL(join(sdk, 'client', 'index.js')).href);
  const { StdioClientTransport } = await import(pathToFileURL(join(sdk, 'client', 'stdio.js')).href);
  const t0 = Date.now();
  const c = new Client({ name: 'rigcast-bench', version: '0' });
  await c.connect(new StdioClientTransport({ command: 'npx', args: ['-y', `--package=${tgz}`, 'rigcast-mcp'], cwd: '/', env, stderr: 'ignore' }));
  const { tools } = await c.listTools();
  Object.assign(out, { s_to_list_tools: (Date.now() - t0) / 1000, tools: tools.map((x) => x.name) });
  await c.close();
}

console.log(JSON.stringify(out, null, 1));

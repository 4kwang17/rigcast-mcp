// rigcast LivLiv stage: runs inside headless Chromium, served by the local rigcast server.
// It implements the same window.rigcast contract as stage.js (init / load / prepare / place / run) for characters that
// @livliv-dev/player 0.7.2 (Apache-2.0) plays: a .livliv package or its folder, a layered PSD (imported once into a
// cached package by Node's request), and a PNGTuber set. No PixiJS, Spine or Live2D code is loaded on this page.
//
// Time never comes from requestAnimationFrame or performance.now(): Node says how many frames to step and which cues
// fire on which frame. The runtime's Puppet is stepped with update(dt) / render(), and the pose each frame is made the
// way the player's own frame loop makes it (PlayerBase.draw in 0.7.2: idle motion, the voice driver, actions, eased
// expressions), from the exported LivelyIdle, TalkMotion and ActionPlayer. Math.random is seeded, and so are the soft
// parts (partsSeed), so a render is the same every time it runs.
import { modelFiles, packageModelJson, VERSION } from './lib/livliv/index.js';
import {
  Puppet, LivelyIdle, ActionPlayer, TalkMotion, defaultParams, PARAM_RANGES, BLINK_HOLD, readModel, loadBlob, brand,
} from './lib/livliv/runtime.js';

const R = {};
window.rigcast = R;

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let W = 0;
let H = 0;
let out = null;   // the output canvas (2D): the character is composited into it at the placement rect
let og = null;
let character = null;
let seed = 7;
const warnings = [];
let readout = null;

const ACTIONS = new Set(['nod', 'shake', 'tilt', 'hop', 'shy']);
// the twelve params the idle motion owns (PlayerBase.draw copies these from LivelyIdle's pose)
const IDLE_KEYS = ['angleX', 'angleY', 'angleZ', 'eyeLOpen', 'eyeROpen', 'eyeBallX', 'eyeBallY', 'browLY', 'browRY', 'bodyX', 'bodyZ', 'breath'];
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const finite = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const DEFAULTS = defaultParams();

function clampParams(n) {
  for (const k of Object.keys(PARAM_RANGES)) {
    const v = +n[k];
    n[k] = v === v ? clamp(v, PARAM_RANGES[k][0], PARAM_RANGES[k][1]) : DEFAULTS[k];
  }
}
function addParams(n, offsets) {
  for (const [k, v] of Object.entries(offsets || {})) {
    if (v && PARAM_RANGES[k]) n[k] = clamp(n[k] + v, PARAM_RANGES[k][0], PARAM_RANGES[k][1]);
  }
}

R.init = async ({ width, height, seed: s }) => {
  seed = (s >>> 0) || 1;
  Math.random = mulberry32(seed); // LivelyIdle and TalkMotion draw from Math.random
  W = width; H = height;
  out = document.createElement('canvas');
  out.width = W; out.height = H;
  og = out.getContext('2d');
  document.body.appendChild(out);
  const probe = document.createElement('canvas').getContext('webgl2');
  let gpu = 'none';
  if (probe) {
    const ext = probe.getExtension('WEBGL_debug_renderer_info');
    gpu = ext ? probe.getParameter(ext.UNMASKED_RENDERER_WEBGL) : probe.getParameter(probe.RENDERER);
    probe.getExtension('WEBGL_lose_context')?.loseContext();
  }
  return { webgl: 2, gpu, player: VERSION };
};

// ---------------------------------------------------------------- the pose, frame by frame
// One frame of @livliv-dev/player 0.7.2's PlayerBase.draw(dt), for a host with no pointer, no face tracking, no
// response profile: the idle motion (breath, blinks, glances, small moves), the voice driver (createSpeech's: mouth
// opening, vowel, and TalkMotion's head and brow moves and talking bob), the actions, the smile and the expressions
// eased at dt * 8 a second.
class Director {
  constructor(params, shown, { blinkRate = 1, blinkHold = 0, grounded = false } = {}) {
    this.n = params;          // the params the renderer reads
    this.shown = shown;       // each expression's weight as shown
    this.user = defaultParams();
    this.lv = new LivelyIdle();
    this.P = defaultParams();
    this.actions = new ActionPlayer();
    this.talk = new TalkMotion();
    this.expr = {};
    this.smile = 0;
    this.wasMouth = 0;
    this.time = 0;
    this.blinkRate = blinkRate;
    this.blinkHold = blinkHold;
    this.grounded = grounded;
    this.move = { x: 0, y: 0, s: 1 };
    this.talkBob = 0;
  }

  setExpression(id, weight = 1) {
    const w = clamp(weight, 0, 1);
    this.smile = id === 'smile' ? w : 0;
    this.expr = id === null || id === 'smile' ? {} : { [id]: w };
  }

  act(id, strength = 1) { this.actions.play(id, strength); }

  /** mouth: {open 0..1, vowel -1..1} for this frame, or null (no lip sync) */
  step(dt, mouth) {
    const n = this.n, lv = this.lv, a = this.actions;
    lv.shown.x = n.angleX; lv.shown.z = n.angleZ;
    Object.assign(n, this.user);
    lv.blinkRate = this.blinkRate;
    lv.blinkHold = this.blinkHold;
    lv.busy = a.busy || this.wasMouth > 0.05;
    lv.tracked = false;
    lv.hold = false;
    lv.faceFree = !this.smile && !Object.values(this.shown).some((w) => w > 0.02);
    lv.look = { x: 0, y: 0 };
    lv.apply(this.P, this.time, dt);
    for (const k of IDLE_KEYS) n[k] = this.P[k];
    n.smile = Math.max(n.smile, this.P.smile);
    const m = this.move;
    m.x = 0; m.y = 0; m.s = 1;
    let talk = 0;
    if (mouth) {
      n.mouthOpen = Math.max(n.mouthOpen, mouth.open);
      n.vowel = mouth.vowel;
      const t = this.talk;
      t.amount = 1; t.bounce = false; t.grounded = this.grounded;
      addParams(n, t.update(mouth.open, dt, n));
      if (t.pauseBlink) lv.nextBlink = Math.min(lv.nextBlink, this.time);
      talk += t.hop;
    }
    this.wasMouth = n.mouthOpen;
    a.grounded = this.grounded;
    addParams(n, a.update(dt));
    if (this.smile) n.smile = Math.max(n.smile, this.smile);
    clampParams(n);
    for (const k of Object.keys(this.expr)) if (!(k in this.shown)) this.shown[k] = 0;
    for (const k of Object.keys(this.shown)) {
      this.shown[k] += ((this.expr[k] ?? 0) * (1 - a.awayW) - this.shown[k]) * Math.min(1, dt * 8);
    }
    m.x = finite(m.x, 0); m.y = finite(m.y, 0); m.s = finite(m.s, 1);
    this.talkBob = finite(talk, 0);
    this.actY = a.y;
    this.time += dt;
  }
}

const VOWEL_SHAPE = { a: 0, i: 1, u: -1, e: 0.6, o: -0.8 }; // LivLiv's vowel: round (o, u) -1 .. wide (i, e) +1

// ---------------------------------------------------------------- characters
function alphaBounds(canvas, w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(canvas, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data;
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (d[(y * w + x) * 4 + 3] > 8) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

class LivLivCharacter {
  constructor() { this.kind = 'livliv'; }

  async load(d) {
    this.canvas = document.createElement('canvas');
    const p = this.puppet = new Puppet(this.canvas);
    p.maxDpr = 1;
    p.prewarm = true;            // as Player: every texture drawn once before the first frame
    p.partsSeed = seed;          // the soft parts' twitches at the same moments every run
    let files;
    if (d.source === 'folder') files = await modelFiles(d.url);
    else files = await modelFiles(await (await fetch(d.url)).blob());
    const mj = packageModelJson([...files.keys()]);
    if (!mj) throw new Error('no model.json in the package');
    const dir = mj.slice(0, mj.length - 'model.json'.length);
    const raw = readModel(JSON.parse(await files.get(mj).text()));
    const byName = new Map();
    for (const [k, b] of files) byName.set(k.slice(k.lastIndexOf('/') + 1), b);
    const get = (path) => files.get(dir + String(path).replace(/^(\.\/|\/)+/, '')) ?? byName.get(String(path).slice(String(path).lastIndexOf('/') + 1));
    const image = (path) => { const b = get(path); return b ? loadBlob(b) : Promise.reject(new Error('image ' + path)); };
    let keyforms;
    if (raw.keyforms) {
      const kb = get(raw.keyforms);
      try { keyforms = kb ? JSON.parse(await kb.text()) : undefined; } catch (e) { keyforms = undefined; }
      if (!keyforms) warnings.push(`${raw.keyforms} is missing or unreadable; the character plays on the rig alone`);
    }
    await p.loadModel(raw, image, { keyforms });
    const m = p.model;
    this.size = [m.canvas[0], m.canvas[1]];
    const exprs = m.expressions || (m.layers.some((l) => l.id === 'expr_smile') ? [{ id: 'smile' }] : []);
    this.expressionIds = new Set(exprs.map((e) => e.id));
    const kind = m.meta ? (m.meta.watermark?.kind ?? 'none') : m.watermark === 'LivLiv' ? 'livliv' : m.watermark ? 'text' : 'none';
    this.mark = { kind, text: kind === 'text' ? String(m.watermark ?? m.meta?.watermark?.text ?? '') : null, center: m.meta?.watermark?.center !== false };
    // expressions the model draws with no talking mouth: a role "mouth" layer hidden while they show (LivLiv's PSD
    // importer does this for a smile mouth), so the lip sync stops while one is on
    const mouthHiddenBy = [...new Set(m.layers.filter((l) => l.role === 'mouth' && l.hide).flatMap((l) => Object.keys(l.hide)))];
    const feel = p.tuning || {};
    this.director = new Director(p.params, p.expr, {
      blinkRate: finite(feel.blink, 1) >= 0 ? finite(feel.blink, 1) : 1,
      blinkHold: p.blinkHandover ? BLINK_HOLD : 0,
      grounded: p.grounded,
    });
    return {
      kind: 'livliv',
      name: m.name,
      format: m.format || 'livemaker-puppet',
      version: m.version ?? 3,
      size: this.size,
      fullBody: p.grounded,
      expressions: exprs.map((e) => ({ id: e.id, label: (e.labels && (e.labels.en || Object.values(e.labels)[0])) || e.label || e.id })),
      watermark: { kind, ...(this.mark.text ? { text: this.mark.text } : {}), ...(kind === 'livliv' ? { center: this.mark.center } : {}) },
      license: m.meta?.license ?? null,
      author: m.meta?.author ?? null,
      mouthHiddenBy,
      parts: p.parts,
      toggles: (p.toggles || []).map((t) => t.id),
    };
  }

  // the Puppet draws the model's canvas into its own; drawn at a reference size here to find where the character is
  measure() {
    const [mw, mh] = this.size;
    const k = Math.min(1, 1024 / Math.max(mw, mh));
    const rw = Math.max(1, Math.round(mw * k)), rh = Math.max(1, Math.round(mh * k));
    const p = this.puppet;
    p.fit = 'whole';
    p.size = [rw, rh];
    p.update(0);
    p.render();
    const b = alphaBounds(this.canvas, rw, rh);
    if (!b) return null;
    return { x: b.x / k, y: b.y / k, width: b.width / k, height: b.height / k };
  }

  cue(c) {
    const D = this.director;
    if (c.type === 'expression') {
      if (c.name === null || c.name === undefined) D.setExpression(null);
      else if (this.expressionIds.has(c.name)) D.setExpression(c.name, typeof c.weight === 'number' ? c.weight : 1);
      else warnings.push('expression not in this model: ' + c.name);
    } else if (c.type === 'motion') {
      if (ACTIONS.has(c.group)) D.act(c.group);
      else warnings.push('not a LivLiv action: ' + c.group + ' (nod, shake, tilt, hop, shy)');
    }
  }

  // one frame at the output size (w x h device pixels)
  step(dt, mouth, w, h) {
    const D = this.director, p = this.puppet;
    D.step(dt, mouth);
    const m = D.move;
    let crouch = 0, dip = 0;
    if (p.grounded) {
      p.setMove(m.x, m.s, D.talkBob, D.actY, m.y);
      m.y = p.move.y;
      crouch = p.crouch; dip = p.dip;
    } else m.y = m.y + D.talkBob + D.actY;
    p.smileChosen = D.smile > 0.02;
    p.away = D.actions.awayW;
    p.view = { x: 0, y: 0, s: 1 };
    p.focusHead = false;
    p.fit = 'whole';
    p.move = { ...m };
    p.crouch = crouch; p.dip = dip;
    p.size = [w, h];
    p.update(dt);
    p.render();
  }

  pose() { return { params: { ...this.puppet.params }, expr: { ...this.puppet.expr }, smile: this.director.smile }; }
}

class PngCharacter {
  constructor() { this.kind = 'pngtuber'; this.mark = { kind: 'none' }; }

  async load(d) {
    const { BodyPlayer } = await import('./lib/livliv/body.js');
    const { PngBody } = await import('./lib/livliv/png.js');
    this.canvas = document.createElement('canvas');
    this.player = new BodyPlayer(this.canvas, new PngBody(), { autoplay: false, idle: false, followPointer: false, maxPixelRatio: 1 });
    const blobs = {};
    for (const [slot, url] of Object.entries(d.pictures)) blobs[slot] = await (await fetch(url)).blob();
    const info = await this.player.load(blobs);
    const bmp = await createImageBitmap(blobs.closed);
    const pw = bmp.width, ph = bmp.height;
    bmp.close();
    // room around the picture for its sway, tilt and hop: PngBody fits the picture into the canvas, bottom centre,
    // at min(w / pw, h / ph) times move.s, so the zoom below brings that back to 1 picture px per canvas px
    this.pad = { x: 0.08, top: 0.12 };
    this.size = [Math.round(pw * (1 + 2 * this.pad.x)), Math.round(ph * (1 + this.pad.top))];
    this.zoom = ph / this.size[1];
    this.params = defaultParams();
    this.shown = {};
    this.director = new Director(this.params, this.shown, { blinkRate: 1, blinkHold: 0, grounded: false });
    return {
      kind: 'livliv',
      name: info.name,
      format: 'pngtuber',
      version: null,
      size: this.size,
      picture: [pw, ph],
      fullBody: false,
      expressions: [],
      pictures: Object.keys(d.pictures),
      watermark: { kind: 'none' },
      license: null,
      author: null,
    };
  }

  draw(dt, w, h) {
    const D = this.director;
    this.player.renderPose({
      params: { ...this.params },
      move: { x: D.move.x, y: D.move.y + D.talkBob + D.actY, s: D.move.s },
      expr: { ...this.shown },
      view: { x: 0, y: 0, zoom: this.zoom, head: false },
    }, dt, [w, h]);
  }

  measure() {
    const [rw, rh] = this.size;
    this.director.step(0, null);
    this.draw(0, rw, rh);
    return alphaBounds(this.canvas, rw, rh);
  }

  cue(c) {
    if (c.type === 'motion') {
      if (ACTIONS.has(c.group)) this.director.act(c.group);
      else warnings.push('not a PNGTuber action: ' + c.group + ' (nod, shake, tilt, hop)');
    }
    // a PNGTuber has no expressions: emotion cues change nothing
  }

  step(dt, mouth, w, h) {
    this.director.step(dt, mouth);
    this.draw(dt, w, h);
  }

  pose() { return { params: { ...this.params }, expr: { ...this.shown }, smile: this.director.smile }; }
}

// ---------------------------------------------------------------- load / prepare / place
R.load = async (d) => {
  character = d.source === 'pngtuber' ? new PngCharacter() : new LivLivCharacter();
  const info = await character.load(d);
  info.warnings = warnings.slice();
  return info;
};

// A layered PSD becomes a standard .livliv package once, here; Node keeps it (by the PSD's sha256) and every render,
// this one included, plays that package.
R.importPsd = async ({ url, name, uploadUrl }) => {
  const { importModel, packLivLiv } = await import('./lib/livliv/import.js');
  const blob = await (await fetch(url)).blob();
  const imported = await importModel(new File([blob], name + '.psd'), { name });
  const packed = await packLivLiv(imported);
  const r = await fetch(uploadUrl, { method: 'POST', body: packed });
  if (!r.ok) throw new Error('could not hand the imported package to rigcast: ' + r.status);
  const rep = imported.report;
  return {
    score: rep.score, inputLayers: rep.inputLayers, outputLayers: rep.outputLayers, unmappedLayers: rep.unmappedLayers,
    mappedRoles: rep.mappedRoles, diagnostics: rep.diagnostics.filter((x) => x.level !== 'info').map((x) => `${x.level}: ${x.message}`),
    expressions: (imported.model.expressions || []).map((e) => e.id), bytes: packed.size,
  };
};

let mouthCfg = null;

R.prepare = (p) => {
  mouthCfg = p.mouth && p.mouth.mode === 'parameter' ? p.mouth : null;
  if (p.mouth && !mouthCfg) warnings.push('LivLiv characters take mouth {mode: "parameter", openParam: "mouthOpen", formParam: "vowel"}; mode "' + p.mouth.mode + '" ignored');
  const bounds = p.frame ? { ...p.frame } : character.measure();
  return { bounds, warnings: warnings.slice() };
};

let placed = null; // where the character's canvas goes in the output: left, top, scale

R.place = (pl) => {
  const b = pl.bounds;
  const crop = Math.max(0.05, Math.min(1, pl.crop || 1));
  const visH = b.height * crop;
  let s = (pl.height * H) / visH;
  if (pl.maxWidth && b.width * s > pl.maxWidth * W) s = (pl.maxWidth * W) / b.width;
  s *= pl.zoom || 1;
  const rw = b.width * s, rh = visH * s;
  const mx = (pl.marginX || 0) * W, my = (pl.marginY || 0) * H;
  let left;
  if (pl.anchorX === 'left') left = mx; else if (pl.anchorX === 'right') left = W - mx - rw; else left = (W - rw) / 2;
  let top;
  if (pl.anchorY === 'top') top = my; else if (pl.anchorY === 'center') top = (H - rh) / 2; else top = H - my - rh;
  left += (pl.offsetX || 0) * W; top += (pl.offsetY || 0) * H;
  const [cw, ch] = character.size;
  let w = Math.max(2, Math.round(cw * s)), h = Math.max(2, Math.round(ch * s));
  const MAX = 8192;
  if (w > MAX || h > MAX) {
    const k = MAX / Math.max(w, h);
    w = Math.round(w * k); h = Math.round(h * k);
    warnings.push(`character drawn at ${w}x${h} (the most a canvas side may be is ${MAX}) and scaled up`);
  }
  placed = { x: Math.round(left - b.x * s), y: Math.round(top - b.y * s), w, h, dw: Math.round(cw * s), dh: Math.round(ch * s) };
  return { scale: s, rect: { x: left, y: top, width: rw, height: rh }, canvas: { x: placed.x, y: placed.y, width: placed.dw, height: placed.dh } };
};

// The mark the package asks for (meta.watermark), drawn the way the player draws it (the exported brand helpers),
// over the part of the character's canvas that is in the frame: a bust crop cuts the canvas's bottom off, and the
// corner mark must not go with it.
function drawMark(ms) {
  const mk = character.mark;
  if (!mk || mk.kind === 'none' || (mk.kind === 'text' && !mk.text)) return;
  const x0 = Math.max(0, placed.x), y0 = Math.max(0, placed.y);
  const x1 = Math.min(W, placed.x + placed.dw), y1 = Math.min(H, placed.y + placed.dh);
  const w = x1 - x0, h = y1 - y0;
  if (w < 16 || h < 16) return;
  og.save();
  og.translate(x0, y0);
  og.beginPath(); og.rect(0, 0, w, h); og.clip();
  if (mk.kind === 'livliv') {
    if (mk.center) brand.drawWatermark(og, w, h, ms, 1);
    else brand.drawCornerLogo(og, w, h, ms, 1);
  } else brand.drawMarkText(og, w, h, mk.text, 1);
  og.restore();
}

function compose(ms) {
  og.clearRect(0, 0, W, H);
  og.imageSmoothingEnabled = true;
  og.imageSmoothingQuality = 'high';
  og.drawImage(character.canvas, 0, 0, placed.w, placed.h, placed.x, placed.y, placed.dw, placed.dh);
  drawMark(ms);
}

// ---------------------------------------------------------------- frames
// Each frame is snapshotted (createImageBitmap) and PNG-encoded in a pool of workers, which also turns the canvas'
// premultiplied alpha back into straight alpha; Node reorders the frames by index before they reach ffmpeg.
const WORKER_SRC = `onmessage = async (e) => {
  const { bmp, i } = e.data;
  const oc = new OffscreenCanvas(bmp.width, bmp.height);
  oc.getContext('2d').drawImage(bmp, 0, 0);
  bmp.close();
  postMessage({ i, blob: await oc.convertToBlob({ type: 'image/png' }) });
};`;
let pool = null;
function encoderPool() {
  if (pool) return pool;
  const n = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 2));
  const url = URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' }));
  const waiting = new Map();
  const workers = Array.from({ length: n }, () => {
    const w = new Worker(url);
    w.onmessage = (e) => { const cb = waiting.get(e.data.i); waiting.delete(e.data.i); cb(e.data.blob); };
    return w;
  });
  let k = 0;
  pool = {
    size: n,
    encode(bmp, i) { return new Promise((ok) => { waiting.set(i, ok); workers[k++ % n].postMessage({ bmp, i }, [bmp]); }); },
  };
  return pool;
}

function mouthAt(job, f) {
  if (!job.mouth || !mouthCfg) return null;
  const gain = mouthCfg.gain || 1;
  const open = clamp((job.mouth.open[f] || 0) * gain, 0, 1);
  let vowel = 0;
  if (mouthCfg.formParam) {
    const v = job.mouth.vowel ? job.mouth.vowel[f] : null;
    vowel = v && v in VOWEL_SHAPE ? VOWEL_SHAPE[v] : clamp(job.mouth.form ? job.mouth.form[f] || 0 : 0, -1, 1);
  }
  return { open, vowel };
}

// job: {fps, frames, capture: 'all'|'last'|[from,to], cues:[{frame,...}], mouth:{open,form,vowel}, postUrl, readout?}
R.run = async (job) => {
  const cues = (job.cues || []).slice().sort((a, b) => a.frame - b.frame);
  const dt = 1 / job.fps;
  let ci = 0;
  let from = 0, to = job.frames - 1;
  if (job.capture === 'last') from = to;
  else if (Array.isArray(job.capture)) { from = job.capture[0]; to = job.capture[1]; }
  const enc = encoderPool();
  const maxInflight = enc.size * 2;
  let inflight = 0, failed = null;
  const sends = [];
  readout = job.readout ? [] : null;
  const t0 = performance.now();
  let drawMs = 0;
  for (let f = 0; f < job.frames; f++) {
    if (failed) throw failed;
    while (ci < cues.length && cues[ci].frame <= f) character.cue(cues[ci++]);
    const d0 = performance.now();
    character.step(f === 0 ? 0 : dt, mouthAt(job, f), placed.w, placed.h);
    compose((f * 1000) / job.fps);
    drawMs += performance.now() - d0;
    if (readout) readout.push(character.pose());
    if (f >= from && f <= to) {
      while (inflight >= maxInflight) await new Promise((ok) => setTimeout(ok, 1));
      const bmp = await createImageBitmap(out);
      inflight++;
      sends.push(enc.encode(bmp, f)
        .then((blob) => fetch(job.postUrl + '&i=' + f, { method: 'POST', body: blob }))
        .then((r) => { if (!r.ok) throw new Error('frame sink refused frame ' + f + ': ' + r.status); })
        .catch((e) => { failed = failed || e; })
        .finally(() => { inflight--; }));
    }
  }
  await Promise.all(sends);
  if (failed) throw failed;
  return { ms: performance.now() - t0, drawMs, workers: enc.size, warnings: warnings.slice() };
};

/** The pose of every frame of the last run that asked for it (readout: true): params, expression weights, smile. */
R.readout = () => readout;
/** Where the character's canvas sits in the output (after place). */
R.placement = () => placed;

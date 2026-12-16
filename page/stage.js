// rigcast stage: runs inside headless Chromium, served by the local rigcast server.
// It owns one PixiJS application (one WebGL canvas) and one character (Spine or Live2D).
// Time never comes from requestAnimationFrame: Node tells it how many frames to step and
// which cues fire on which frame, so a render is the same every time it runs.
(() => {
  'use strict';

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

  R.loadScript = (url) => new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = url;
    s.onload = resolve;
    s.onerror = () => reject(new Error('could not load ' + url));
    document.head.appendChild(s);
  });

  let app = null;
  let W = 0;
  let H = 0;
  let character = null;
  const warnings = [];

  function glRendererName(gl) {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  }

  R.init = async ({ width, height, seed, scripts }) => {
    Math.random = mulberry32((seed >>> 0) || 1); // Live2D blink / idle choice use Math.random
    for (const s of scripts || []) await R.loadScript(s);
    W = width; H = height;
    app = new PIXI.Application({
      width, height, backgroundAlpha: 0, antialias: true, premultipliedAlpha: true,
      preserveDrawingBuffer: true, autoStart: false, sharedTicker: false, resolution: 1,
      powerPreference: 'high-performance',
    });
    app.ticker.stop();
    if (PIXI.Ticker && PIXI.Ticker.shared) PIXI.Ticker.shared.autoStart = false, PIXI.Ticker.shared.stop();
    document.body.appendChild(app.view);
    const gl = app.renderer.gl;
    return { webgl: (typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext) ? 2 : 1, gpu: glRendererName(gl) };
  };

  // ---------------------------------------------------------------- Spine
  // Works with the official spine-webgl builds 3.8 (namespace spine.webgl) and 4.0 - 4.3 (flat namespace).
  function patchBatcher38(NS) {
    // 3.8 blends alpha with the colour factors (SRC_ALPHA, ...), which squares alpha at soft edges when the
    // canvas starts transparent. 4.x blends alpha with ONE. Give 3.8 the 4.x behaviour.
    const PB = NS.PolygonBatcher.prototype;
    if (PB.__rigcast) return;
    PB.__rigcast = true;
    PB.begin = function (shader) {
      const gl = this.context.gl;
      if (this.isDrawing) throw new Error('PolygonBatch is already drawing.');
      this.drawCalls = 0; this.shader = shader; this.lastTexture = null; this.isDrawing = true;
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(this.srcBlend, this.dstBlend, gl.ONE, this.dstBlend);
    };
    PB.setBlendMode = function (src, dst) {
      const gl = this.context.gl;
      this.srcBlend = src; this.dstBlend = dst;
      if (this.isDrawing) { this.flush(); gl.blendFuncSeparate(src, dst, gl.ONE, dst); }
    };
  }

  function waitAssets(am) {
    return new Promise((resolve, reject) => {
      const tick = () => {
        if (am.hasErrors && am.hasErrors()) return reject(new Error('spine assets failed: ' + JSON.stringify(am.getErrors())));
        if (am.isLoadingComplete()) return resolve();
        setTimeout(tick, 10);
      };
      tick();
    });
  }

  function guessPmaFromImage(img) {
    // Straight-alpha textures have soft-edge pixels brighter than their alpha; premultiplied ones never do.
    try {
      const c = document.createElement('canvas');
      const w = Math.min(img.width, 512), h = Math.min(img.height, 512);
      c.width = w; c.height = h;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0, w, h);
      const d = g.getImageData(0, 0, w, h).data;
      let soft = 0, bright = 0;
      for (let i = 0; i < d.length; i += 4) {
        const a = d[i + 3];
        if (a > 8 && a < 247) {
          soft++;
          if (Math.max(d[i], d[i + 1], d[i + 2]) > a + 12) bright++;
        }
      }
      if (soft < 50) return null;
      return bright / soft < 0.02;
    } catch (e) { return null; }
  }

  class SpineCharacter {
    constructor() { this.kind = 'spine'; this.mouth = null; this.hidden = []; }

    async load(d) {
      const sp = window.spine;
      if (!sp) throw new Error('spine runtime not loaded');
      this.sp = sp;
      this.v3 = !!sp.webgl;
      const NS = sp.webgl || sp;
      this.NS = NS;
      if (this.v3) patchBatcher38(NS);
      const gl = app.renderer.gl;
      this.ctx = new NS.ManagedWebGLRenderingContext(gl);
      this.sr = new NS.SceneRenderer(app.view, this.ctx, true);
      // 4.3 dropped the premultipliedAlpha argument (PMA comes from the atlas page)
      this.drawTakesPma = /premultipliedAlpha/.test(String(this.sr.drawSkeleton));
      const am = new NS.AssetManager(this.ctx, d.base);
      am.loadTextureAtlas(d.atlas);
      if (d.binary) am.loadBinary(d.skeleton); else am.loadText(d.skeleton);
      await waitAssets(am);
      const atlas = am.get(d.atlas);
      const loader = new sp.AtlasAttachmentLoader(atlas);
      const reader = d.binary ? new sp.SkeletonBinary(loader) : new sp.SkeletonJson(loader);
      reader.scale = d.scale || 1;
      const raw = am.get(d.skeleton);
      const data = reader.readSkeletonData(d.binary ? raw : JSON.parse(raw));
      this.data = data;

      // premultiplied alpha: mapping value > atlas flag (4.x) > file name > texture heuristic
      let pma = null, pmaSource = 'mapping';
      if (typeof d.pma === 'boolean') pma = d.pma;
      if (pma === null && atlas.pages.some((p) => typeof p.pma === 'boolean')) { pma = atlas.pages.some((p) => p.pma); pmaSource = 'atlas'; }
      if (pma === null && /pma/i.test(d.atlas + ' ' + atlas.pages.map((p) => p.name).join(' '))) { pma = true; pmaSource = 'filename'; }
      if (pma === null) {
        const tex = atlas.pages[0] && atlas.pages[0].texture;
        const img = tex && tex.getImage ? tex.getImage() : null;
        const g = img ? guessPmaFromImage(img) : null;
        pma = g === null ? false : g; pmaSource = 'texture-heuristic';
      }
      this.pma = pma; this.pmaSource = pmaSource;

      const sk = new sp.Skeleton(data);
      this.skeleton = sk;
      const skinNames = data.skins.map((s) => s.name);
      let skinUsed = null;
      if (d.skin && skinNames.includes(d.skin)) { sk.setSkinByName(d.skin); skinUsed = d.skin; }
      else if (skinNames.length > 1) {
        const def = data.defaultSkin;
        const empty = !def || (def.getAttachments ? def.getAttachments().length === 0 : false);
        if (empty) { const s = skinNames.find((n) => n !== 'default'); sk.setSkinByName(s); skinUsed = s; warnings.push('default skin is empty, using skin "' + s + '"'); }
      }
      this.skinUsed = skinUsed || (data.defaultSkin ? data.defaultSkin.name : null);
      this.setupPose();
      const stateData = new sp.AnimationStateData(data);
      stateData.defaultMix = typeof d.defaultMix === 'number' ? d.defaultMix : 0.2;
      this.state = new sp.AnimationState(stateData);
      return this.describe();
    }

    setupPose() {
      const sk = this.skeleton;
      if (sk.setupPose) sk.setupPose(); else sk.setToSetupPose();
      if (sk.setSlotsToSetupPose && !sk.setupPose) sk.setSlotsToSetupPose();
    }

    describe() {
      const data = this.data;
      const slotAtt = {};
      for (const skin of data.skins) {
        const entries = skin.getAttachments ? skin.getAttachments() : [];
        for (const e of entries) {
          const slot = data.slots[e.slotIndex];
          if (!slot) continue;
          (slotAtt[slot.name] = slotAtt[slot.name] || new Set()).add(e.name ?? e.placeholder); // 4.3 renamed it
        }
      }
      return {
        kind: 'spine',
        runtime: this.v3 ? '3.8' : (window.spine.VERSION || '4.x'),
        version: data.version,
        pma: this.pma, pmaSource: this.pmaSource,
        skins: data.skins.map((s) => s.name), skin: this.skinUsed,
        animations: data.animations.map((a) => ({ name: a.name, duration: +a.duration.toFixed(3) })),
        bones: data.bones.map((b) => b.name),
        slots: data.slots.map((s) => ({ name: s.name, bone: s.boneData.name, setup: s.attachmentName || null, attachments: slotAtt[s.name] ? [...slotAtt[s.name]] : [] })),
        events: (data.events || []).map((e) => e.name),
        width: data.width, height: data.height,
      };
    }

    // ---- per-frame control
    setMouthConfig(m) { this.mouthCfg = m || null; this.mouthEntry = null; }

    startMouthTrack() {
      const m = this.mouthCfg;
      if (!m || m.mode !== 'animation') return;
      const anim = this.data.findAnimation(m.animation);
      if (!anim) { warnings.push('mouth animation not found: ' + m.animation); return; }
      const e = this.state.setAnimation(m.track, m.animation, true);
      e.alpha = 0;
      if (m.style === 'scrub') { e.timeScale = 0; }
      e.mixDuration = 0;
      this.mouthEntry = e;
      this.mouthDur = anim.duration;
    }

    cue(c) {
      const st = this.state;
      switch (c.type) {
        case 'anim': {
          if (!this.data.findAnimation(c.name)) { warnings.push('animation not found: ' + c.name); return; }
          const e = st.setAnimation(c.track, c.name, !!c.loop);
          if (typeof c.mix === 'number') e.mixDuration = c.mix;
          if (typeof c.alpha === 'number') e.alpha = c.alpha;
          if (c.thenEmpty) st.addEmptyAnimation(c.track, typeof c.mix === 'number' ? c.mix : 0.2, 0);
          return;
        }
        case 'clear':
          st.setEmptyAnimation(c.track, typeof c.mix === 'number' ? c.mix : 0.2);
          return;
        default:
          return; // expression/motion cues are Live2D only
      }
    }

    applyMouth(m) {
      const cfg = this.mouthCfg;
      if (!cfg || !m) return;
      const open = Math.max(0, Math.min(1, m.open * (cfg.gain || 1)));
      const sk = this.skeleton;
      if (cfg.mode === 'attachment') {
        const th = cfg.threshold || 0.12;
        let name = null;
        if (open < th) name = cfg.closed || null; // null: keep whatever the emotion animation shows
        else if (cfg.vowels && m.vowel && cfg.vowels[m.vowel] && open >= (cfg.vowelThreshold || 0.3)) name = cfg.vowels[m.vowel];
        else if (open < (cfg.openThreshold || 0.45)) name = cfg.half || cfg.open || null;
        else name = cfg.open || cfg.half || null;
        if (name) { try { sk.setAttachment(cfg.slot, name); } catch (e) { /* missing attachment: ignore */ } }
      } else if (cfg.mode === 'animation' && this.mouthEntry) {
        if (cfg.style === 'scrub') { this.mouthEntry.trackTime = open * this.mouthDur * 0.999; this.mouthEntry.alpha = 1; }
        else this.mouthEntry.alpha = open;
      } else if (cfg.mode === 'bone') {
        const bone = sk.findBone(cfg.bone);
        if (!bone) return;
        const p = bone.pose || bone;
        const v = (cfg.min ?? 0) + ((cfg.max ?? 1) - (cfg.min ?? 0)) * open;
        const prop = cfg.property || 'scaleY';
        if (prop === 'scaleX' || prop === 'scaleY') p[prop] *= v; else p[prop] += v;
      }
    }

    // Lip sync writes over the pose after the animations; put its targets back to the setup pose first,
    // otherwise a value written last frame would stick wherever no animation keys it.
    resetMouthTarget() {
      const cfg = this.mouthCfg, sk = this.skeleton;
      if (!cfg) return;
      if (cfg.mode === 'attachment') {
        const slot = sk.findSlot(cfg.slot);
        if (slot) { try { sk.setAttachment(cfg.slot, slot.data.attachmentName || null); } catch (e) { /* ignore */ } }
      } else if (cfg.mode === 'bone') {
        const bone = sk.findBone(cfg.bone);
        if (bone) { if (bone.setToSetupPose) bone.setToSetupPose(); else if (bone.setupPose) bone.setupPose(); }
      }
    }

    step(dt, mouth) {
      const sk = this.skeleton;
      this.resetMouthTarget();
      if (this.mouthEntry && this.mouthCfg && this.mouthCfg.style === 'scrub') this.applyMouth(mouth);
      this.state.update(dt);
      this.state.apply(sk);
      if (!(this.mouthEntry && this.mouthCfg.style === 'scrub')) this.applyMouth(mouth);
      for (const n of this.hidden) { try { sk.setAttachment(n, null); } catch (e) { /* ignore */ } }
      if (sk.update) sk.update(dt);
      sk.updateWorldTransform(this.sp.Physics ? this.sp.Physics.update : undefined);
    }

    // bounds of the posed skeleton in skeleton units (y up), with the skeleton at the origin, scale 1
    measure(samples) {
      const sk = this.skeleton, sp = this.sp;
      const sx = sk.scaleX, sy = sk.scaleY, x = sk.x, y = sk.y;
      sk.scaleX = 1; sk.scaleY = 1; sk.x = 0; sk.y = 0;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      const off = new sp.Vector2(), size = new sp.Vector2();
      for (const t of samples) {
        this.step(t, null);
        sk.getBounds(off, size, []);
        if (!isFinite(off.x) || size.x <= 0) continue;
        minX = Math.min(minX, off.x); minY = Math.min(minY, off.y);
        maxX = Math.max(maxX, off.x + size.x); maxY = Math.max(maxY, off.y + size.y);
      }
      sk.scaleX = sx; sk.scaleY = sy; sk.x = x; sk.y = y;
      if (!isFinite(minX)) return null;
      return { x: minX, y: minY, width: maxX - minX, height: maxY - minY, yUp: true };
    }

    place(p) {
      // p: {scale, cx, bottom} in output pixels. Spine world is y-up with the camera showing [0,W]x[0,H].
      const sk = this.skeleton;
      sk.scaleX = p.scale; sk.scaleY = p.scale;
      sk.x = p.originX; sk.y = H - p.originY; // originY is measured from the top (screen space)
    }

    makeLayer() {
      const self = this;
      const layer = new PIXI.Container();
      layer._render = function (renderer) {
        renderer.batch.reset(); renderer.geometry.reset(); renderer.shader.reset(); renderer.state.reset();
        const cam = self.sr.camera;
        cam.setViewport(W, H);
        cam.position.x = W / 2; cam.position.y = H / 2; cam.zoom = 1;
        renderer.gl.viewport(0, 0, W, H);
        self.sr.begin();
        if (self.drawTakesPma) self.sr.drawSkeleton(self.skeleton, self.pma); else self.sr.drawSkeleton(self.skeleton);
        self.sr.end();
        renderer.state.reset(); renderer.texture.reset(); renderer.geometry.reset(); renderer.shader.reset();
      };
      return layer;
    }
  }

  // ---------------------------------------------------------------- Live2D
  class Live2DCharacter {
    constructor() { this.kind = 'live2d'; this.mouthNow = null; }

    async load(d) {
      if (!window.Live2DCubismCore) throw new Error('Live2D Cubism Core is not loaded (run: rigcast-mcp fetch live2d-core --accept-live2d-license)');
      if (!PIXI.live2d) throw new Error('pixi live2d plugin not loaded');
      const model = await PIXI.live2d.Live2DModel.from(d.model, { autoUpdate: false, autoHitTest: false, autoFocus: false, ticker: null });
      this.model = model;
      const im = model.internalModel;
      this.im = im;
      im.on('beforeModelUpdate', () => this.applyMouth());
      this.elapsed = 0;
      const core = im.coreModel.getModel ? im.coreModel.getModel() : im.coreModel._model;
      const prm = core && core.parameters;
      const params = [];
      if (prm) for (let i = 0; i < prm.count; i++) params.push({ id: prm.ids[i], min: prm.minimumValues[i], max: prm.maximumValues[i], default: prm.defaultValues[i] });
      this.paramIds = new Set(params.map((p) => p.id));
      this.cfgOpen = null;
      return {
        kind: 'live2d',
        coreVersion: (() => { try { const v = Live2DCubismCore.Version.csmGetVersion(); return ((v >>> 24) & 0xff) + '.' + ((v >>> 16) & 0xff) + '.' + (v & 0xffff); } catch (e) { return null; } })(),
        mocVersion: (() => { try { return Live2DCubismCore.Version.csmGetLatestMocVersion(); } catch (e) { return null; } })(),
        parameters: params,
        width: im.originalWidth, height: im.originalHeight,
      };
    }

    setMouthConfig(m) { this.mouthCfg = m || null; }
    startMouthTrack() {}

    applyMouth() {
      const cfg = this.mouthCfg, m = this.mouthNow;
      if (!cfg || !m) return;
      const cm = this.im.coreModel;
      const open = Math.max(0, Math.min(1, m.open * (cfg.gain || 1)));
      if (cfg.openParam && this.paramIds.has(cfg.openParam)) cm.setParameterValueById(cfg.openParam, open);
      if (cfg.formParam && this.paramIds.has(cfg.formParam) && typeof m.form === 'number' && open > 0.05) {
        const cur = cm.getParameterValueById(cfg.formParam);
        const w = Math.min(1, open * 1.2) * (cfg.formWeight ?? 0.6);
        cm.setParameterValueById(cfg.formParam, cur * (1 - w) + m.form * w);
      }
    }

    async cue(c) {
      const model = this.model;
      switch (c.type) {
        case 'expression':
          if (c.name) await model.expression(c.name);
          else { const em = this.im.motionManager.expressionManager; if (em) em.resetExpression(); }
          return;
        case 'motion':
          await model.motion(c.group, c.index, typeof c.priority === 'number' ? c.priority : 3);
          return;
        default:
          return;
      }
    }

    step(dt, mouth) {
      this.mouthNow = mouth;
      this.model.update(Math.max(dt * 1000, 0.001));
    }

    measure() {
      // tight bounds from the drawn meshes (model3 canvases are often much larger than the character)
      const im = this.im;
      for (let i = 0; i < 3; i++) { this.model.update(16.7); app.renderer.render(app.stage); }
      const cm = im.coreModel;
      const n = cm.getDrawableCount();
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let i = 0; i < n; i++) {
        if (cm.getDrawableOpacity && cm.getDrawableOpacity(i) < 0.05) continue;
        if (cm.getDrawableDynamicFlagIsVisible && !cm.getDrawableDynamicFlagIsVisible(i)) continue;
        const v = im.getDrawableVertices(i);
        for (let k = 0; k < v.length; k += 2) {
          minX = Math.min(minX, v[k]); maxX = Math.max(maxX, v[k]);
          minY = Math.min(minY, v[k + 1]); maxY = Math.max(maxY, v[k + 1]);
        }
      }
      if (!isFinite(minX)) return null;
      return { x: minX, y: minY, width: maxX - minX, height: maxY - minY, yUp: false };
    }

    place(p) {
      this.model.scale.set(p.scale);
      this.model.position.set(p.originX, p.originY);
    }

    makeLayer() { return this.model; }
  }

  // ---------------------------------------------------------------- load / place / run
  R.load = async (d) => {
    character = d.kind === 'spine' ? new SpineCharacter() : new Live2DCharacter();
    const info = await character.load(d);
    app.stage.addChild(character.makeLayer());
    info.warnings = warnings.slice();
    return info;
  };

  // After the mapping is known: mouth control, hidden slots, and the character's bounds for placement.
  R.prepare = (p) => {
    character.setMouthConfig(p.mouth);
    if (character.kind === 'spine') {
      character.hidden = (p.hideSlots || []).filter((n) => character.skeleton.findSlot(n));
      if (p.idle && character.data.findAnimation(p.idle)) { const e = character.state.setAnimation(0, p.idle, true); e.mixDuration = 0; }
    }
    const bounds = p.frame ? { ...p.frame, yUp: character.kind === 'spine' } : character.measure([0, 0.25, 0.25, 0.25, 0.25]);
    if (character.kind === 'spine') { character.state.clearTracks(); character.setupPose(); }
    return { bounds, warnings: warnings.slice() };
  };

  // Placement: fit the (optionally cropped) bounds into the canvas. All in output pixels, y down.
  R.place = (pl) => {
    const b = pl.bounds;
    const crop = Math.max(0.05, Math.min(1, pl.crop || 1));
    const visH = b.height * crop;
    let s = (pl.height * H) / visH;
    if (pl.maxWidth && b.width * s > pl.maxWidth * W) s = (pl.maxWidth * W) / b.width;
    s *= pl.zoom || 1;
    // character rectangle on screen
    const rw = b.width * s, rh = visH * s;
    const mx = (pl.marginX || 0) * W, my = (pl.marginY || 0) * H;
    let left;
    if (pl.anchorX === 'left') left = mx; else if (pl.anchorX === 'right') left = W - mx - rw; else left = (W - rw) / 2;
    let top;
    if (pl.anchorY === 'top') top = my; else if (pl.anchorY === 'center') top = (H - rh) / 2; else top = H - my - rh;
    left += (pl.offsetX || 0) * W; top += (pl.offsetY || 0) * H;
    // map bounds' top-left to (left, top)
    let originX, originY;
    if (b.yUp) {
      // skeleton y up: top of bounds is b.y + b.height; screen y = H - worldY
      originX = left - b.x * s;
      originY = top + (b.y + b.height) * s; // screen y of skeleton origin
    } else {
      originX = left - b.x * s;
      originY = top - b.y * s;
    }
    const p = { scale: s, originX, originY };
    character.place(p);
    return { scale: s, rect: { x: left, y: top, width: rw, height: rh } };
  };

  // Frame capture. Shipping raw RGBA through the browser's network stack is slow under DevTools
  // instrumentation, so each frame is snapshotted (createImageBitmap) and PNG-encoded in a pool of
  // workers; PNG export also turns the canvas' premultiplied alpha back into straight alpha.
  // Node reorders the frames by index before they reach ffmpeg.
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

  // job: {fps, frames, capture: 'all'|'last'|[from,to], cues:[{frame,...}], mouth:{open,form,vowel}, postUrl}
  R.run = async (job) => {
    const cues = (job.cues || []).slice().sort((a, b) => a.frame - b.frame);
    const dt = 1 / job.fps;
    let ci = 0;
    let from = 0, to = job.frames - 1;
    if (job.capture === 'last') from = to;
    else if (Array.isArray(job.capture)) { from = job.capture[0]; to = job.capture[1]; }
    character.startMouthTrack();
    const enc = encoderPool();
    const maxInflight = enc.size * 2;
    let inflight = 0, failed = null;
    const sends = [];
    const t0 = performance.now();
    for (let f = 0; f < job.frames; f++) {
      if (failed) throw failed;
      while (ci < cues.length && cues[ci].frame <= f) await character.cue(cues[ci++]);
      const mouth = job.mouth ? { open: job.mouth.open[f] || 0, form: job.mouth.form ? job.mouth.form[f] || 0 : 0, vowel: job.mouth.vowel ? job.mouth.vowel[f] : null } : null;
      character.step(f === 0 ? 0 : dt, mouth);
      app.renderer.render(app.stage);
      if (f >= from && f <= to) {
        while (inflight >= maxInflight) await new Promise((ok) => setTimeout(ok, 1));
        const bmp = await createImageBitmap(app.view);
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
    return { ms: performance.now() - t0, workers: enc.size, warnings: warnings.slice() };
  };
})();

// "Kyu" (큐, the broadcast cue word): rigcast's own sample mascot, drawn procedurally with Canvas 2D
// and rigged as a Spine 4.2 JSON skeleton. Original work, MIT licensed with the rest of rigcast.
// Everything is drawn in skeleton space (y up, feet at y = 0) at S pixels per unit.
(() => {
  'use strict';
  const S = 2;
  const INK = '#2a2238';
  const C = {
    skin: '#ffe7da', skinShade: '#f4c4b0', hair: '#3d3b80', hairHi: '#7d80d8', hairShade: '#2b2961',
    hood: '#ff6b4a', hoodShade: '#dc4d2f', hoodHi: '#ff8a6a', cream: '#fff3da', tights: '#2f2b47',
    mint: '#3fe0b0', lamp: '#ff3d3d', irisTop: '#1b4f70', irisBot: '#5de8c8', pupil: '#12293f',
    mouthIn: '#7a2340', tongue: '#ff8b8b', blush: '#ff8fa3', tear: '#9ad9ff', gear: '#3a3354',
    band: '#575078', lampCore: '#fff2ec', lampOn: '#ff6a5a', lampRim: '#c81e2e', lampGlow: '#ff5a50',
  };
  // 'rgba(r,g,b,a)' from '#rrggbb' (same string the colours were written as before palettes existed)
  const rgbaOf = (hex, a) => `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${a})`;

  // ------------------------------------------------------------ drawing helpers (skeleton space)
  const parts = [];
  function part(name, bbox, draw) { parts.push({ name, bbox, draw }); }
  function ell(g, x, y, rx, ry) { g.beginPath(); g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); }
  function fillStroke(g, fill, lw = 5, stroke = INK) {
    if (fill) { g.fillStyle = fill; g.fill(); }
    if (lw) { g.lineWidth = lw; g.strokeStyle = stroke; g.stroke(); }
  }
  function line(g, pts, lw, color = INK) {
    g.beginPath(); g.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
    g.lineWidth = lw; g.strokeStyle = color; g.stroke();
  }
  function curve(g, x0, y0, cx, cy, x1, y1, lw, color = INK) {
    g.beginPath(); g.moveTo(x0, y0); g.quadraticCurveTo(cx, cy, x1, y1);
    g.lineWidth = lw; g.strokeStyle = color; g.stroke();
  }
  function vgrad(g, y0, y1, c0, c1) { const gr = g.createLinearGradient(0, y0, 0, y1); gr.addColorStop(0, c0); gr.addColorStop(1, c1); return gr; }

  // ------------------------------------------------------------ parts
  part('hair_back', [-260, 410, 260, 880], (g) => {
    g.beginPath();
    g.moveTo(-205, 445);
    g.bezierCurveTo(-262, 560, -255, 765, -170, 825);
    g.bezierCurveTo(-90, 878, 90, 878, 170, 825);
    g.bezierCurveTo(255, 765, 262, 560, 205, 445);
    g.bezierCurveTo(178, 428, 150, 440, 128, 468);
    g.lineTo(-128, 468);
    g.bezierCurveTo(-150, 440, -178, 428, -205, 445);
    g.closePath();
    fillStroke(g, vgrad(g, 860, 430, C.hair, C.hairShade), 5);
  });

  part('face', [-205, 395, 205, 805], (g) => {
    g.beginPath();
    g.moveTo(0, 792);
    g.bezierCurveTo(112, 792, 192, 722, 192, 612);
    g.bezierCurveTo(192, 505, 112, 420, 0, 408);
    g.bezierCurveTo(-112, 420, -192, 505, -192, 612);
    g.bezierCurveTo(-192, 722, -112, 792, 0, 792);
    g.closePath();
    fillStroke(g, C.skin, 5);
    // soft shade under the bangs
    g.save(); g.clip();
    const sh = g.createLinearGradient(0, 720, 0, 650); sh.addColorStop(0, 'rgba(240,170,150,0.55)'); sh.addColorStop(1, 'rgba(240,170,150,0)');
    g.fillStyle = sh; g.fillRect(-200, 640, 400, 160);
    g.restore();
  });

  // eyes are drawn for the left eye (outer corner on the left) and mirrored for the right one
  const EX = -78, EY = 590;
  function eyeBase(g, rx, ry, irx, iry, lift = 0) {
    ell(g, EX, EY - 2 + lift, rx, ry); g.fillStyle = '#ffffff'; g.fill();
    g.save(); ell(g, EX, EY - 2 + lift, rx, ry); g.clip();
    ell(g, EX + 2, EY - 6, irx, iry);
    g.fillStyle = vgrad(g, EY + iry, EY - iry, C.irisTop, C.irisBot); g.fill();
    ell(g, EX + 2, EY - 1, irx * 0.45, iry * 0.48); g.fillStyle = C.pupil; g.fill();
    ell(g, EX + 2, EY - 6, irx, iry); g.lineWidth = 2.5; g.strokeStyle = 'rgba(18,41,63,0.8)'; g.stroke();
    g.beginPath(); g.arc(EX - 8, EY + 13, Math.max(4, irx * 0.32), 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill();
    g.beginPath(); g.arc(EX + 11, EY - 22, Math.max(2.5, irx * 0.16), 0, Math.PI * 2); g.fill();
    g.restore();
  }
  function upperLash(g, top, lw = 8) {
    g.lineCap = 'round';
    curve(g, EX - 42, EY + 8, EX - 2, top, EX + 38, EY + 20, lw);
    line(g, [EX - 41, EY + 9, EX - 54, EY + 22], 6);
    curve(g, EX - 20, EY - 48, EX, EY - 52, EX + 18, EY - 46, 3);
  }
  part('eye_open', [EX - 62, EY - 62, EX + 52, EY + 72], (g) => { eyeBase(g, 36, 46, 28, 38); upperLash(g, EY + 58); });
  part('eye_wide', [EX - 62, EY - 66, EX + 52, EY + 80], (g) => { eyeBase(g, 39, 51, 19, 25, 2); upperLash(g, EY + 66); });
  part('eye_happy', [EX - 50, EY - 30, EX + 50, EY + 50], (g) => {
    g.lineCap = 'round'; curve(g, EX - 34, EY - 12, EX, EY + 44, EX + 34, EY - 12, 9);
  });
  part('eye_closed', [EX - 50, EY - 40, EX + 50, EY + 30], (g) => {
    g.lineCap = 'round'; curve(g, EX - 34, EY + 6, EX, EY - 30, EX + 34, EY + 6, 8);
    line(g, [EX - 30, EY - 2, EX - 40, EY - 12], 4); line(g, [EX - 14, EY - 9, EX - 18, EY - 22], 4);
  });
  function lid(g, xo, yo, xi, yi) {
    g.beginPath(); g.moveTo(xo, yo); g.lineTo(xi, yi); g.lineTo(xi + 20, EY + 90); g.lineTo(xo - 20, EY + 90); g.closePath();
    g.fillStyle = C.skin; g.fill();
    g.lineCap = 'round'; line(g, [xo, yo, xi, yi], 8);
  }
  part('eye_sad', [EX - 62, EY - 62, EX + 52, EY + 60], (g) => {
    eyeBase(g, 36, 46, 28, 38);
    lid(g, EX - 46, EY + 4, EX + 40, EY + 30);
    curve(g, EX - 20, EY - 48, EX, EY - 52, EX + 18, EY - 46, 3);
  });
  part('eye_angry', [EX - 62, EY - 62, EX + 52, EY + 60], (g) => {
    eyeBase(g, 36, 46, 26, 34);
    lid(g, EX - 46, EY + 30, EX + 40, EY + 6);
    curve(g, EX - 20, EY - 48, EX, EY - 52, EX + 18, EY - 46, 3);
  });

  part('brow', [-128, 650, -34, 696], (g) => {
    g.lineCap = 'round'; curve(g, -116, 664, -84, 688, -46, 672, 9, C.hairShade);
  });

  const MY = 498;
  function mouthShape(g, rx, ry, opts = {}) {
    ell(g, 0, MY - 1, rx, ry); g.fillStyle = C.mouthIn; g.fill();
    g.save(); ell(g, 0, MY - 1, rx, ry); g.clip();
    if (opts.tongue) { ell(g, 0, MY - ry * 0.75, rx * 0.62, ry * 0.45); g.fillStyle = C.tongue; g.fill(); }
    if (opts.teeth) { g.fillStyle = '#ffffff'; g.fillRect(-rx, MY + ry * 0.35, rx * 2, ry); }
    g.restore();
    ell(g, 0, MY - 1, rx, ry); g.lineWidth = 4; g.strokeStyle = INK; g.stroke();
  }
  const MB = [-44, MY - 30, 44, MY + 26];
  part('mouth_closed', MB, (g) => { g.lineCap = 'round'; curve(g, -15, MY + 4, 0, MY - 9, 15, MY + 4, 4.5); });
  part('mouth_frown', MB, (g) => { g.lineCap = 'round'; curve(g, -15, MY - 5, 0, MY + 9, 15, MY - 5, 4.5); });
  part('mouth_smile', MB, (g) => {
    g.beginPath(); g.moveTo(-21, MY + 7); g.bezierCurveTo(-19, MY - 20, 19, MY - 20, 21, MY + 7); g.closePath();
    g.fillStyle = C.mouthIn; g.fill();
    g.save(); g.clip(); ell(g, 0, MY - 12, 12, 7); g.fillStyle = C.tongue; g.fill(); g.restore();
    g.lineJoin = 'round'; g.lineWidth = 4; g.strokeStyle = INK; g.stroke();
  });
  part('mouth_half', MB, (g) => mouthShape(g, 11, 7));
  part('mouth_a', MB, (g) => mouthShape(g, 18, 18, { tongue: true }));
  part('mouth_i', MB, (g) => mouthShape(g, 22, 7, { teeth: true }));
  part('mouth_u', MB, (g) => mouthShape(g, 8, 9));
  part('mouth_e', MB, (g) => mouthShape(g, 18, 11, { teeth: true }));
  part('mouth_o', MB, (g) => mouthShape(g, 13, 16, { tongue: true }));
  part('mouth_wavy', MB, (g) => {
    g.lineCap = 'round'; g.lineJoin = 'round';
    g.beginPath(); g.moveTo(-20, MY);
    for (let i = 0; i < 4; i++) g.quadraticCurveTo(-15 + i * 10, MY + (i % 2 ? -7 : 7), -10 + i * 10, MY);
    g.lineWidth = 4.5; g.strokeStyle = INK; g.stroke();
  });

  part('blush', [-160, 508, 160, 566], (g) => {
    for (const x of [-112, 112]) {
      const gr = g.createRadialGradient(x, 536, 2, x, 536, 38);
      gr.addColorStop(0, 'rgba(255,143,163,0.9)'); gr.addColorStop(1, 'rgba(255,143,163,0)');
      g.save(); g.translate(x, 536); g.scale(1, 0.45); g.translate(-x, -536);
      g.fillStyle = gr; g.beginPath(); g.arc(x, 536, 38, 0, Math.PI * 2); g.fill(); g.restore();
      g.lineCap = 'round';
      for (const d of [-12, 0, 12]) line(g, [x + d - 5, 528, x + d + 3, 544], 3, '#e8607a');
    }
  });

  part('hair_front', [-245, 430, 245, 870], (g) => {
    const pts = [[-150, 672], [-120, 626], [-96, 690], [-64, 638], [-38, 700], [-8, 648], [22, 702], [52, 643], [84, 692], [115, 630], [146, 676], [172, 612]];
    g.beginPath();
    g.moveTo(-210, 652);
    g.bezierCurveTo(-234, 580, -228, 500, -196, 452);
    g.bezierCurveTo(-180, 500, -170, 560, -172, 612);
    let px = -172, py = 612;
    for (const [x, y] of pts) {
      const mx = (px + x) / 2, my = (py + y) / 2;
      const down = y < py;
      g.quadraticCurveTo(mx + (down ? 6 : -6), my + (down ? 8 : -2), x, y);
      px = x; py = y;
    }
    g.bezierCurveTo(170, 560, 180, 500, 196, 452);
    g.bezierCurveTo(228, 500, 234, 580, 210, 652);
    g.bezierCurveTo(216, 782, 122, 860, 0, 860);
    g.bezierCurveTo(-122, 860, -216, 782, -210, 652);
    g.closePath();
    const gr = g.createLinearGradient(-120, 860, 60, 620); gr.addColorStop(0, C.hairHi); gr.addColorStop(0.35, C.hair); gr.addColorStop(1, C.hairShade);
    g.lineJoin = 'round';
    fillStroke(g, gr, 5);
    g.save(); g.clip();
    g.lineCap = 'round';
    g.globalAlpha = 0.55; curve(g, -130, 782, 0, 826, 130, 782, 14, C.hairHi); g.globalAlpha = 1;
    for (const [x, y] of [[-120, 630], [-64, 640], [-8, 650], [52, 645], [115, 632]]) curve(g, x * 0.35, 845, x * 0.8, 760, x, y + 25, 2.5, 'rgba(42,34,56,0.35)');
    g.restore();
  });

  part('ahoge', [-40, 820, 120, 990], (g) => {
    g.beginPath(); g.moveTo(-12, 836);
    g.bezierCurveTo(-26, 892, 22, 932, 72, 966);
    g.bezierCurveTo(30, 922, 4, 888, 14, 836);
    g.closePath(); g.lineJoin = 'round';
    fillStroke(g, C.hair, 4);
  });

  function lampBall(g, on) {
    const x = 72, y = 966;
    if (on) {
      const halo = g.createRadialGradient(x, y, 6, x, y, 36);
      halo.addColorStop(0, rgbaOf(C.lampGlow, 0.55)); halo.addColorStop(1, rgbaOf(C.lampGlow, 0));
      g.fillStyle = halo; g.beginPath(); g.arc(x, y, 36, 0, Math.PI * 2); g.fill();
    }
    const gr = g.createRadialGradient(x - 5, y + 6, 2, x, y, 16);
    if (on) { gr.addColorStop(0, C.lampCore); gr.addColorStop(0.35, C.lampOn); gr.addColorStop(1, C.lampRim); }
    else { gr.addColorStop(0, '#b9b2c9'); gr.addColorStop(1, '#5d5670'); }
    g.beginPath(); g.arc(x, y, 15, 0, Math.PI * 2); fillStroke(g, gr, 3.5);
  }
  part('lamp_on', [30, 924, 114, 1008], (g) => lampBall(g, true));
  part('lamp_off', [50, 944, 94, 988], (g) => lampBall(g, false));

  part('headset', [-240, 440, 240, 890], (g) => {
    g.lineCap = 'round';
    g.beginPath(); g.moveTo(-202, 612); g.bezierCurveTo(-218, 795, -120, 876, 0, 876); g.bezierCurveTo(120, 876, 218, 795, 202, 612);
    g.lineWidth = 17; g.strokeStyle = INK; g.stroke(); g.lineWidth = 9; g.strokeStyle = C.band; g.stroke();
    // mic boom from the left cup to the mouth
    g.beginPath(); g.moveTo(-206, 566); g.bezierCurveTo(-200, 500, -140, 470, -78, 474);
    g.lineWidth = 9; g.strokeStyle = INK; g.stroke(); g.lineWidth = 4; g.strokeStyle = C.band; g.stroke();
    g.beginPath(); g.roundRect(-92, 462, 30, 24, 11); fillStroke(g, C.mint, 4);
    for (const s of [-1, 1]) {
      g.beginPath(); g.roundRect(s * 202 - 24, 556, 48, 92, 20); fillStroke(g, C.gear, 4.5);
      g.beginPath(); g.roundRect(s * 202 + (s < 0 ? -24 : 12), 574, 12, 56, 6); g.fillStyle = C.mint; g.fill();
    }
  });

  part('torso', [-180, 150, 180, 470], (g) => {
    g.lineJoin = 'round';
    ell(g, 0, 434, 96, 34); fillStroke(g, C.hoodShade, 5);                     // hood behind the neck
    g.beginPath(); g.roundRect(-27, 400, 54, 62, 14); fillStroke(g, C.skin, 4); // neck
    g.fillStyle = C.skinShade; g.fillRect(-25, 402, 50, 16);
    g.beginPath();
    g.moveTo(-62, 440);
    g.bezierCurveTo(-122, 438, -152, 420, -152, 380);
    g.lineTo(-149, 330);
    g.bezierCurveTo(-151, 262, -154, 212, -142, 172);
    g.bezierCurveTo(-60, 156, 60, 156, 142, 172);
    g.bezierCurveTo(154, 212, 151, 262, 149, 330);
    g.lineTo(152, 380);
    g.bezierCurveTo(152, 420, 122, 438, 62, 440);
    g.bezierCurveTo(30, 414, -30, 414, -62, 440);
    g.closePath();
    fillStroke(g, vgrad(g, 440, 170, C.hoodHi, C.hood), 5);
    g.save(); g.clip();
    g.fillStyle = C.hoodShade; g.fillRect(-160, 150, 320, 36);                 // hem band
    g.restore();
    g.beginPath(); g.moveTo(-82, 196); g.lineTo(82, 196); g.lineTo(64, 266); g.quadraticCurveTo(0, 276, -64, 266); g.closePath();
    fillStroke(g, rgbaOf(C.hoodShade, 0.55), 3.5);                             // pocket
    g.lineCap = 'round';
    line(g, [-22, 424, -27, 352], 5, C.cream); line(g, [22, 424, 28, 350], 5, C.cream);
    g.beginPath(); g.roundRect(-33, 336, 12, 18, 4); fillStroke(g, C.cream, 3);
    g.beginPath(); g.roundRect(22, 334, 12, 18, 4); fillStroke(g, C.cream, 3);
    // the "cue" mark: a ring with a tail (drawn, not a font glyph)
    g.beginPath(); g.arc(76, 362, 15, 0, Math.PI * 2); g.lineWidth = 5; g.strokeStyle = C.mint; g.stroke();
    line(g, [83, 353, 95, 340], 5, C.mint);
  });

  part('arm', [-222, 168, -92, 440], (g) => {
    g.lineCap = 'round';
    const path = () => { g.beginPath(); g.moveTo(-136, 402); g.quadraticCurveTo(-160, 330, -168, 262); };
    path(); g.lineWidth = 64; g.strokeStyle = INK; g.stroke();
    g.beginPath(); g.arc(-170, 224, 25, 0, Math.PI * 2); fillStroke(g, C.skin, 4.5);
    path(); g.lineWidth = 55; g.strokeStyle = C.hood; g.stroke();
    ell(g, -168, 258, 29, 11); fillStroke(g, C.hoodShade, 3.5);
  });

  part('leg', [-84, -6, -6, 190], (g) => {
    g.beginPath(); g.roundRect(-68, 36, 46, 150, 16); fillStroke(g, C.tights, 4);
    g.beginPath(); g.moveTo(-80, 14); g.bezierCurveTo(-82, 50, -14, 52, -12, 20); g.lineTo(-12, 6); g.quadraticCurveTo(-46, -2, -80, 6); g.closePath();
    fillStroke(g, C.cream, 4);
    g.save(); g.clip(); g.fillStyle = C.hood; g.fillRect(-90, -10, 90, 20); g.restore();
    g.beginPath(); g.moveTo(-80, 14); g.bezierCurveTo(-82, 50, -14, 52, -12, 20); g.lineTo(-12, 6); g.quadraticCurveTo(-46, -2, -80, 6); g.closePath();
    g.lineWidth = 4; g.strokeStyle = INK; g.stroke();
  });

  function drop(g, x, y, r) {
    g.beginPath(); g.moveTo(x, y + r * 1.9);
    g.bezierCurveTo(x + r * 0.9, y + r * 0.6, x + r, y - r * 0.2, x, y - r);
    g.bezierCurveTo(x - r, y - r * 0.2, x - r * 0.9, y + r * 0.6, x, y + r * 1.9);
    g.closePath(); fillStroke(g, C.tear, 3);
    g.beginPath(); g.arc(x - r * 0.3, y - r * 0.1, r * 0.22, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill();
  }
  part('tear', [-140, 490, -100, 565], (g) => drop(g, -120, 520, 12));
  part('sweat', [150, 680, 210, 770], (g) => drop(g, 179, 712, 18));
  part('anger', [118, 758, 194, 834], (g) => {
    g.lineCap = 'round'; const x = 156, y = 796, c = '#ff3d55';
    for (const [sx, sy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      g.beginPath(); g.moveTo(x + sx * 8, y + sy * 30); g.quadraticCurveTo(x + sx * 8, y + sy * 8, x + sx * 30, y + sy * 8);
      g.lineWidth = 7; g.strokeStyle = c; g.stroke();
    }
  });

  // ------------------------------------------------------------ render parts, crop, pack
  function renderPart(p) {
    const [x0, y0, x1, y1] = p.bbox;
    const w = Math.ceil((x1 - x0) * S), h = Math.ceil((y1 - y0) * S);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.setTransform(S, 0, 0, -S, -x0 * S, y1 * S);
    p.draw(g);
    const d = g.getImageData(0, 0, w, h).data;
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (d[(y * w + x) * 4 + 3] > 0) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
    }
    if (maxX < 0) throw new Error('empty part ' + p.name);
    const pad = 2;
    minX = Math.max(0, minX - pad); minY = Math.max(0, minY - pad); maxX = Math.min(w - 1, maxX + pad); maxY = Math.min(h - 1, maxY + pad);
    const cw = maxX - minX + 1, ch = maxY - minY + 1;
    // centre of the cropped image in skeleton space
    const cx = x0 + (minX + cw / 2) / S, cy = y1 - (minY + ch / 2) / S;
    return { name: p.name, canvas: c, sx: minX, sy: minY, w: cw, h: ch, cx, cy, width: cw / S, height: ch / S };
  }

  function pack(items, width) {
    const sorted = items.slice().sort((a, b) => b.h - a.h);
    let x = 2, y = 2, rowH = 0;
    for (const it of sorted) {
      if (x + it.w + 2 > width) { x = 2; y += rowH + 2; rowH = 0; }
      it.ax = x; it.ay = y; x += it.w + 2; rowH = Math.max(rowH, it.h);
    }
    return Math.ceil((y + rowH + 2) / 4) * 4;
  }

  // ------------------------------------------------------------ skeleton
  const BONES = [
    ['root', null, 0, 0], ['hip', 'root', 0, 175], ['leg_l', 'hip', -45, 175], ['leg_r', 'hip', 45, 175],
    ['torso', 'hip', 0, 190], ['arm_l', 'torso', -130, 405], ['arm_r', 'torso', 130, 405], ['neck', 'torso', 0, 420],
    ['head', 'neck', 0, 450], ['eye_l', 'head', -78, 590], ['eye_r', 'head', 78, 590], ['brow_l', 'head', -80, 672],
    ['brow_r', 'head', 80, 672], ['mouth', 'head', 0, 498], ['ahoge', 'head', 2, 840], ['lamp', 'ahoge', 72, 966],
    ['fx_tear', 'head', -120, 528], ['fx_sweat', 'head', 179, 720], ['fx_anger', 'head', 156, 796],
  ];
  const world = Object.fromEntries(BONES.map(([n, , x, y]) => [n, [x, y]]));

  // slot: [name, bone, setup attachment, colour, attachments (region names), mirrored]
  const SLOTS = [
    ['hair_back', 'head', 'hair_back', null, ['hair_back']],
    ['leg_l', 'leg_l', 'leg', null, ['leg']],
    ['leg_r', 'leg_r', 'leg', null, ['leg'], true],
    ['torso', 'torso', 'torso', null, ['torso']],
    ['arm_l', 'arm_l', 'arm', null, ['arm']],
    ['arm_r', 'arm_r', 'arm', null, ['arm'], true],
    ['face', 'head', 'face', null, ['face']],
    ['blush', 'head', 'blush', 'ffffff00', ['blush']],
    ['eye_l', 'eye_l', 'eye_open', null, ['eye_open', 'eye_wide', 'eye_happy', 'eye_closed', 'eye_sad', 'eye_angry']],
    ['eye_r', 'eye_r', 'eye_open', null, ['eye_open', 'eye_wide', 'eye_happy', 'eye_closed', 'eye_sad', 'eye_angry'], true],
    ['mouth', 'mouth', 'mouth_closed', null, ['mouth_closed', 'mouth_frown', 'mouth_smile', 'mouth_half', 'mouth_a', 'mouth_i', 'mouth_u', 'mouth_e', 'mouth_o', 'mouth_wavy']],
    ['hair_front', 'head', 'hair_front', null, ['hair_front']],
    ['brow_l', 'brow_l', 'brow', null, ['brow']],
    ['brow_r', 'brow_r', 'brow', null, ['brow'], true],
    ['ahoge', 'ahoge', 'ahoge', null, ['ahoge']],
    ['lamp', 'lamp', 'lamp_on', null, ['lamp_on', 'lamp_off']],
    ['headset', 'head', 'headset', null, ['headset']],
    ['tear', 'fx_tear', 'tear', 'ffffff00', ['tear']],
    ['sweat', 'fx_sweat', 'sweat', 'ffffff00', ['sweat']],
    ['anger', 'fx_anger', 'anger', 'ffffff00', ['anger']],
  ];

  // ------------------------------------------------------------ animations
  const TAU = Math.PI * 2;
  const r3 = (v) => Math.round(v * 1000) / 1000;
  function sample(dur, step, fn) {
    const out = []; const n = Math.round(dur / step);
    for (let i = 0; i <= n; i++) { const t = r3(i * step); out.push({ time: t, ...fn(t) }); }
    return out;
  }
  const rot = (dur, fn, step = 0.1) => sample(dur, step, (t) => ({ value: r3(fn(t)) }));
  const tr = (dur, fn, step = 0.1) => sample(dur, step, (t) => { const [x, y] = fn(t); return { x: r3(x), y: r3(y) }; });
  const sc = (dur, fn, step = 0.1) => sample(dur, step, (t) => { const [x, y] = fn(t); return { x: r3(x), y: r3(y) }; });
  const hold = (v) => [{ time: 0, value: v }];
  const att = (name) => [{ time: 0, name }];
  const both = (o) => ({ eye_l: o, eye_r: o });
  const hex = (a) => 'ffffff' + Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16).padStart(2, '0');
  const rgba = (dur, fn, step = 0.1) => sample(dur, step, (t) => ({ color: hex(fn(t)) }));
  const show = [{ time: 0, color: 'ffffffff' }];
  function keyed(list, prop) { return list.map(([t, v]) => (prop === 'value' ? { time: t, value: v } : { time: t, x: v[0], y: v[1] })); }

  function animations() {
    const A = {};
    const I = 3.2, w = TAU / I;
    A.idle = {
      bones: {
        torso: { scale: sc(I, (t) => [1, 1 + 0.012 * Math.sin(w * t)]) },
        head: { rotate: rot(I, (t) => 1.6 * Math.sin(w * t + 0.6)), translate: tr(I, (t) => [0, 2.5 * Math.sin(2 * w * t)]) },
        ahoge: { rotate: rot(I, (t) => 6 * Math.sin(w * t - 0.9)) },
        arm_l: { rotate: rot(I, (t) => -2 * Math.sin(w * t)) },
        arm_r: { rotate: rot(I, (t) => 2 * Math.sin(w * t)) },
      },
      slots: {
        ...both({ attachment: att('eye_open') }),
        mouth: { attachment: att('mouth_closed') },
        lamp: { attachment: att('lamp_on'), rgba: rgba(I, (t) => 0.82 + 0.18 * Math.sin(2 * w * t)) },
      },
    };
    const T = 0.6;
    A.talk = {
      slots: { mouth: { attachment: [['mouth_half', 0], ['mouth_a', 0.1], ['mouth_e', 0.2], ['mouth_o', 0.3], ['mouth_i', 0.4], ['mouth_half', 0.5]].map(([n, t]) => ({ time: t, name: n })) } },
      bones: { head: { rotate: rot(T, (t) => 1.2 * Math.sin((TAU * t) / T)) } },
    };
    const H = 1.2;
    A.happy = {
      slots: { ...both({ attachment: att('eye_happy') }), mouth: { attachment: att('mouth_smile') }, blush: { rgba: show }, lamp: { attachment: att('lamp_on'), rgba: show } },
      bones: {
        head: { rotate: rot(H, (t) => 3 * Math.sin((TAU * t) / H)), translate: tr(H, (t) => [0, 7 * Math.abs(Math.sin((TAU * t) / H))], 0.05) },
        brow_l: { translate: [{ time: 0, x: 0, y: 6 }] }, brow_r: { translate: [{ time: 0, x: 0, y: 6 }] },
        ahoge: { rotate: rot(H, (t) => 12 * Math.sin((2 * TAU * t) / H), 0.05) },
        arm_l: { rotate: rot(H, (t) => -6 - 4 * Math.sin((TAU * t) / H)) }, arm_r: { rotate: rot(H, (t) => 6 + 4 * Math.sin((TAU * t) / H)) },
      },
    };
    const D = 2.4;
    A.sad = {
      slots: {
        ...both({ attachment: att('eye_sad') }), mouth: { attachment: att('mouth_frown') }, lamp: { attachment: att('lamp_off'), rgba: show },
        tear: { rgba: rgba(D, (t) => (t < 1.8 ? 1 : Math.max(0, 1 - (t - 1.8) / 0.5))) },
      },
      bones: {
        brow_l: { rotate: hold(14), translate: [{ time: 0, x: 0, y: -2 }] }, brow_r: { rotate: hold(-14), translate: [{ time: 0, x: 0, y: -2 }] },
        head: { rotate: rot(D, (t) => -4 + Math.sin((TAU * t) / D)), translate: [{ time: 0, x: 0, y: -10 }] },
        ahoge: { rotate: rot(D, (t) => -62 + 3 * Math.sin((TAU * t) / D)) },
        fx_tear: { translate: tr(D, (t) => [0, -16 * t]) },
        arm_l: { rotate: hold(-3) }, arm_r: { rotate: hold(3) },
      },
    };
    const G = 0.8;
    A.angry = {
      slots: { ...both({ attachment: att('eye_angry') }), mouth: { attachment: att('mouth_e') }, anger: { rgba: show }, lamp: { attachment: att('lamp_on'), rgba: show } },
      bones: {
        brow_l: { rotate: hold(-18), translate: [{ time: 0, x: 4, y: -6 }] }, brow_r: { rotate: hold(18), translate: [{ time: 0, x: -4, y: -6 }] },
        head: { rotate: rot(G, (t) => 2.2 * Math.sin((2 * TAU * t) / G), 0.05) },
        fx_anger: { scale: sc(G, (t) => { const s = 1 + 0.15 * Math.max(0, Math.sin((TAU * t) / G)); return [s, s]; }, 0.05) },
        ahoge: { rotate: hold(-8) },
        arm_l: { rotate: hold(8) }, arm_r: { rotate: hold(-8) },
      },
    };
    A.surprised = {
      slots: { ...both({ attachment: att('eye_wide') }), mouth: { attachment: att('mouth_o') }, sweat: { rgba: show } },
      bones: {
        torso: { translate: keyed([[0, [0, 0]], [0.15, [0, 26]], [0.35, [0, 0]], [0.45, [0, 4]], [0.55, [0, 0]]], 'xy') },
        brow_l: { translate: [{ time: 0, x: 0, y: 0 }, { time: 0.12, x: 0, y: 16 }] }, brow_r: { translate: [{ time: 0, x: 0, y: 0 }, { time: 0.12, x: 0, y: 16 }] },
        ahoge: { rotate: keyed([[0, 0], [0.12, -25], [0.3, 10], [0.5, -4], [0.7, 0]], 'value') },
        head: { rotate: keyed([[0, 0], [0.15, -3], [0.5, 0]], 'value') },
        arm_l: { rotate: keyed([[0, 0], [0.15, -24], [0.6, -14]], 'value') }, arm_r: { rotate: keyed([[0, 0], [0.15, 24], [0.6, 14]], 'value') },
      },
    };
    const E = 1.6;
    A.embarrassed = {
      slots: { ...both({ attachment: att('eye_closed') }), mouth: { attachment: att('mouth_wavy') }, blush: { rgba: show }, sweat: { rgba: show } },
      bones: {
        head: { rotate: rot(E, (t) => 5 + 2 * Math.sin((TAU * t) / E)) },
        brow_l: { rotate: hold(8) }, brow_r: { rotate: hold(-8) },
        ahoge: { rotate: rot(E, (t) => 10 * Math.sin((2 * TAU * t) / E), 0.05) },
      },
    };
    const K = 2.4;
    A.thinking = {
      slots: { ...both({ attachment: att('eye_open') }), mouth: { attachment: att('mouth_closed') } },
      bones: {
        eye_l: { translate: [{ time: 0, x: 5, y: 7 }] }, eye_r: { translate: [{ time: 0, x: 5, y: 7 }] },
        brow_r: { translate: [{ time: 0, x: 0, y: 9 }] }, brow_l: { rotate: hold(-6) },
        mouth: { translate: [{ time: 0, x: 9, y: 0 }], rotate: hold(-10) },
        head: { rotate: rot(K, (t) => 7 + Math.sin((TAU * t) / K)) },
        ahoge: { rotate: rot(K, (t) => -30 + 4 * Math.sin((TAU * t) / K)) },
      },
    };
    A.blink = {
      bones: { eye_l: { scale: keyed([[0, [1, 1]], [0.06, [1, 0.1]], [0.09, [1, 0.1]], [0.16, [1, 1]]], 'xy') }, eye_r: { scale: keyed([[0, [1, 1]], [0.06, [1, 0.1]], [0.09, [1, 0.1]], [0.16, [1, 1]]], 'xy') } },
    };
    A.nod = {
      bones: { head: { translate: keyed([[0, [0, 0]], [0.2, [0, -12]], [0.45, [0, 2]], [0.7, [0, 0]]], 'xy'), rotate: keyed([[0, 0], [0.2, -2], [0.7, 0]], 'value') } },
    };
    A.wave = {
      bones: { arm_r: { rotate: keyed([[0, 0], [0.3, 135], [0.5, 158], [0.7, 122], [0.9, 158], [1.1, 122], [1.3, 145], [1.8, 0]], 'value') } },
    };
    return A;
  }

  // A palette variant redraws the same rig in other colours under another file name. Without one, build()
  // gives the original Kyu, byte for byte.
  let FILE = 'kyu', HASH = 'rigcast-kyu-1';
  function withVariant(variant, fn) {
    const saved = { ...C }, savedFile = FILE, savedHash = HASH;
    try {
      for (const [k, v] of Object.entries(variant.palette || {})) {
        if (!(k in C) || !/^#[0-9a-f]{6}$/i.test(String(v))) throw new Error('bad palette entry ' + k);
        C[k] = v;
      }
      if (!/^[a-z][a-z0-9-]{0,31}$/.test(variant.file || '')) throw new Error('bad variant file name');
      FILE = variant.file; HASH = variant.hash || 'rigcast-' + variant.file + '-1';
      return fn();
    } finally { Object.assign(C, saved); FILE = savedFile; HASH = savedHash; }
  }

  window.rigcastMascot = {
    build(atlasWidth = 2048, variant) {
      if (variant) return withVariant(variant, () => window.rigcastMascot.build(atlasWidth));
      const items = parts.map(renderPart);
      const byName = Object.fromEntries(items.map((i) => [i.name, i]));
      const H = pack(items, atlasWidth);
      const atlas = document.createElement('canvas'); atlas.width = atlasWidth; atlas.height = H;
      const g = atlas.getContext('2d', { willReadFrequently: true });
      for (const it of items) g.drawImage(it.canvas, it.sx, it.sy, it.w, it.h, it.ax, it.ay, it.w, it.h);
      // premultiplied RGBA, top row first
      const d = g.getImageData(0, 0, atlasWidth, H).data;
      const pm = new Uint8Array(d.length);
      for (let i = 0; i < d.length; i += 4) {
        const a = d[i + 3];
        pm[i] = Math.round((d[i] * a) / 255); pm[i + 1] = Math.round((d[i + 1] * a) / 255); pm[i + 2] = Math.round((d[i + 2] * a) / 255); pm[i + 3] = a;
      }
      const atlasText = [`${FILE}.png`, `\tsize: ${atlasWidth}, ${H}`, '\tfilter: Linear, Linear', '\tpma: true',
        ...items.flatMap((it) => [it.name, `\tbounds: ${it.ax}, ${it.ay}, ${it.w}, ${it.h}`])].join('\n') + '\n';

      const bones = BONES.map(([name, parent, x, y]) => {
        const b = { name };
        if (parent) { b.parent = parent; b.x = x - world[parent][0]; b.y = y - world[parent][1]; }
        return b;
      });
      const slots = SLOTS.map(([name, bone, a, color]) => ({ name, bone, attachment: a, ...(color ? { color } : {}) }));
      const skin = {};
      for (const [name, bone, , , regions, mirror] of SLOTS) {
        skin[name] = {};
        // mirrored (right-side) slots reuse the image drawn around the left bone, flipped around their own bone
        const [bx, by] = world[mirror ? bone.replace(/_r$/, '_l') : bone];
        for (const r of regions) {
          const it = byName[r];
          const ox = it.cx - bx, oy = it.cy - by;
          skin[name][r] = mirror
            ? { scaleX: -1, x: r3(-ox), y: r3(oy), width: r3(it.width), height: r3(it.height) }
            : { x: r3(ox), y: r3(oy), width: r3(it.width), height: r3(it.height) };
        }
      }
      const skeleton = {
        skeleton: { hash: HASH, spine: '4.2.0', x: -260, y: 0, width: 520, height: 1010, images: './', audio: '' },
        bones, slots, skins: [{ name: 'default', attachments: skin }], animations: animations(),
      };
      return { skeleton, atlasText, width: atlasWidth, height: H, rgba: pm };
    },
  };
})();

#!/usr/bin/env node
// Writes the layered PSD of Kyu, rigcast's own MIT mascot, from the Kyu sample rig: one layer per part, named the way
// artists name PSD layers for 2D rigging (face, eye_l, eye_l_closed, mouth_open, front_hair ...), alternate states as
// hidden layers. Everything in it is MIT, and making it needs no Spine runtime, browser or PSD library: an all-MIT
// "PSD in, clip out" sample for the LivLiv path. It is the same code make_sample_rig can call (makeKyuPsd in
// src/livliv.ts).
//
//   npm run build && node scripts/make-kyu-psd.mjs [kyu rig folder = examples/kyu] [out.psd = <folder>/psd/kyu.psd]
//
// Needs ffmpeg on PATH (to read kyu.png).
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeKyuPsd } from '../dist/livliv.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const kyu = resolve(process.argv[2] || join(root, 'examples', 'kyu'));
if (!existsSync(join(kyu, 'kyu.json'))) throw new Error(`${kyu}/kyu.json is missing: run \`npx rigcast-mcp sample-rig ${kyu}\` or make_sample_rig first`);
const r = await makeKyuPsd(kyu, process.argv[3] ? resolve(process.argv[3]) : undefined);
console.log(JSON.stringify(r));

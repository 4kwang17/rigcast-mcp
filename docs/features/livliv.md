# Licence-free characters: .livliv packages, layered PSDs and PNGTuber sets

![Kyu, drawn from a layered PSD, talking through the LivLiv path on a checkerboard (the checkerboard is transparency)](livliv-kyu-psd.gif)

*The all-MIT Kyu PSD (`makeKyuPsd`), 4 s of the Korean demo script (lines 2 and 3, voice: Raon-Speech-9B, which drives the
mouth only; the GIF has no audio), rendered by `render_clip` at 540x720, preset `wipe-tile`, then laid over a checkerboard
and turned into this GIF with ffmpeg palettegen. No Spine or Live2D file was loaded.*

rigcast can now render three more kinds of character, all through
[LivLiv Player](https://github.com/livliv-dev/player) (`@livliv-dev/player` 0.7.2, Apache-2.0):

| Pass as `model` | Recognised by | Played as |
|---|---|---|
| a `.livliv` package (any file name), or its folder (`model.json` + `textures/`) | a ZIP holding a `model.json` whose `format` is `livliv-model` (or a pre-4 package) | the package itself |
| a layered `.psd` (8 or 16 bits a channel) | the `8BPS` signature | imported once by LivLiv's importer into a package, cached by the PSD's sha256 under `~/.cache/rigcast-mcp/livliv/`, then played |
| a PNGTuber set: a folder (or one of its pictures) with `*closed.png` and `*open.png`, optionally `*blink.png` and `*blink-open.png` | the names plus real picture signatures (PNG / WebP / JPEG) and equal sizes | LivLiv's `BodyPlayer` + `PngBody` |

Spine and Live2D are still found first, so a folder with a Spine export and its PSD still renders the Spine rig; pass the
`.psd` itself to use the PSD.

## The claim, and how it was tested

**Claim (falsifiable):** rigcast renders `.livliv`, layered-PSD and PNGTuber characters into deterministic alpha
talking-host clips; the mapped emotion shows at line midpoints in at least 6 of 7 lines; the rendered mouth follows the
voice; and no Spine or Cubism file is served on this path.

**Baseline:** at 31ae029 (before this work) none of the three formats loads. `resolveModel` from that commit's
`dist/model.js` rejects all five inputs tried (a `.livliv`, its folder, a PSD, a PNGTuber folder and its `closed`
picture) with "unsupported model file" or "no .model3.json, .skel or Spine .json".

**Not first:** Adobe Character Animator and Reallusion Cartoon Animator turn layered PSDs into lip-synced video with
transparency, in paid desktop GUIs; LivLiv Player itself plays these characters live in a browser. What is new here is
narrower: an open-source, headless, MCP-driven route from a script or voice files to a deterministic alpha clip.

Everything below was measured on 2026-12-17 on one Linux machine (Intel Arc integrated GPU through ANGLE/OpenGL ES,
Chrome via Playwright, ffmpeg 8), with three LivLiv featured characters as `.livliv` test packages (kept in a scratch
folder, never committed, see [THIRD_PARTY.md](../../THIRD_PARTY.md#character-assets)), the Kyu PSD below and a Kyu
PNGTuber set.

### Format coverage, over the real MCP server

`inspect_model` then `render_clip` (540x720, `wipe-tile`, one text-timed line with a `nod`) through the SDK's stdio
client:

| Input | inspect_model | render_clip | Notes |
|---|---|---|---|
| `.livliv` package (Sena) | 0.87 s, licence echoed | 96 frames, VP9, `alpha_mode=1` | warns `"surprised" is not in this model` |
| same package unpacked to a folder | 0.81 s | 96 frames, `alpha_mode=1` | |
| `.livliv` package (Kujira) | 0.83 s, licence `CC-BY-NC-SA-4.0` and author echoed | 96 frames, `alpha_mode=1` | all 5 standard expressions |
| Kyu PSD | 0.64 s (cached; the first call, import included, took 0.87 s), import score 92/100 | 96 frames, `alpha_mode=1` | expressions `smile`, `laugh`, `shy`; warns for `angry`, `sad`, `surprised` |
| Kyu PNGTuber set (4 pictures) | 0.44 s | 96 frames, `alpha_mode=1` | |

No `.k2d` or `.mbtk` file was available, so those importer formats are untested here.

### No proprietary runtime

Each render's served-file log (the local server logs every file the page fetches) holds 16 files for a package or a
cached PSD (the page, its script, 13 LivLiv modules, the package), 18 when a PSD is imported (plus LivLiv's `import`
entry and the PSD) and 21 for a PNGTuber (plus LivLiv's `body` and `png` entries and the four pictures). Across 22
logged renders: 0 files matching `spine`, `live2d` or `cubism`.

### Determinism

Frames are stepped by rigcast, never by the clock; `Math.random` and LivLiv's soft-part seed are seeded. The 4-line
Korean demo script (Raon-Speech-9B voice files, 548 frames, 497 of them inside lines), 540x720:

| Character | Runs compared | Decoded-frame md5 lists | Unique frames | Blinks |
|---|---|---|---|---|
| Kyu PSD (cached package) | 2 | identical, 548/548 | 548/548 (497/497 talking) | 4 |
| Sena `.livliv` | 2 (before and after a mapping change that does not touch drawing) | identical | 548/548 | 4 |
| Kujira `.livliv`, 7-emotion script (591 frames) | 3 (one from an earlier session at 1b4acd2) | identical | 591/591 | 7 |

Scope: "deterministic" means the same machine, the same Chrome and the same GL backend. The same PSD render under
`RIGCAST_GL=swiftshader` gave 0/548 frames identical to ANGLE on the GPU (mean PSNR 43.1 dB over RGBA; also 548/548
unique, 4 blinks; 32.0 s against 12.7 s). Two imports of the same PSD into fresh caches produced packages that differ
only in `meta.created`, and their renders were identical (105/105 frames, PSNR inf); rigcast still plays the cached
package, so a PSD is imported once.

### Alpha

libvpx-decoded WebM, every 10th frame (55 frames), 540x720:

| Character | `alpha_mode` | transparent | opaque | partial |
|---|---|---|---|---|
| Sena `.livliv` | 1 | 51.4 % | 45.0 % | 3.7 % |
| Kyu PSD | 1 | 27.2 % | 69.6 % | 3.3 % |
| Kyu PNGTuber (`crop: 1`) | 1 | 44.0 % | 52.6 % | 3.4 % |

### Emotions

rigcast emotion → LivLiv standard expression id, the first one the model has:

| rigcast | LivLiv | |
|---|---|---|
| happy | `smile`, else `laugh` | `smile` is also LivLiv's `smile` *parameter*: happy shows as smile = 1 |
| embarrassed | `shy` | |
| angry | `angry`, else `puffed` | |
| sad | `sad` | |
| surprised | `surprised` | |
| neutral, thinking | none | |

A missing id is named in a warning (`LivLiv expression "surprised" is not in this model: emotion "surprised" is
unmapped`), and the line falls back the way every rigcast backend does (surprised → happy, angry → sad → neutral). A
line's `expression` can show any id the model has, including its own `x_...` ones. Gestures: a line's `motion` can be
`nod`, `shake`, `tilt`, `hop` or `shy`.

Read back from the page at the 7 line midpoints of a 7-emotion script:

- Kujira (`.livliv`, all five ids): **7/7**. sad, angry, surprised and shy at weight 1.0, happy through the smile
  parameter at 1.0, neutral and thinking with no expression.
- Kyu PSD: 4/7. LivLiv 0.7.2's importer makes expressions from layer roles only (`smile`, `laugh`, `shy`, `starry_eyes`,
  `puffed`), so `sad`, `angry` and `surprised` do not exist in any imported PSD; those three lines fall back, with
  warnings.
- PNGTuber: no expressions; emotions change nothing (the mapping says so in its notes).

### Lip sync, measured on the rendered pixels

Method: each render is repeated as a counterfactual in which the mouth parameter is zeroed just before every frame is
drawn (everything else, including the head moves the voice drives, is the same). The per-frame mean absolute difference
between the two renders inside the mouth's box is what the mouth drew; its Pearson r with the applied `mouthOpen` is
reported. Same 4 voice lines, 497 talking frames:

| Character | r, talking frames | r, all 548 frames |
|---|---|---|
| Kyu PSD | **0.767** | 0.845 |
| Sena `.livliv` | **0.607** | 0.712 |
| Kyu PNGTuber (whole frame: open/closed is a picture swap at mouthOpen > 0.18) | 0.457 | 0.638 |

The applied `mouthOpen` against the voice's per-frame RMS: r = 0.735 (the same envelope drives every backend). The
earlier, simpler metric (mouth box against frame 0) gives 0.717 for the PSD but 0.118 for Sena, because head moves and
expression patches change the box too; that is why the counterfactual is used.

**Rule bug found and fixed:** LivLiv's PSD importer gives `smile` a still smile mouth and hides the talking mouth while
it shows. With `happy → smile`, three of the demo script's four lines (happy, surprised → happy, happy) lost their lip
sync: r was 0.181 on the PSD. The page now reports which expressions hide the mouth (`info.mouthHiddenBy`) and the
proposal takes the next id (`laugh`), or warns when there is none. Regression assertion: the mapping test in
`test/livliv.test.mjs`.

**Second rule bug fixed:** a PSD or package kept beside a Spine export of the same name (`hero.psd` next to `hero.json`)
read `hero.rigcast.json`, the Spine mapping: no emotions, the mouth setting ignored, and `inspect_model`'s
`save_mapping` would have overwritten the Spine file. A package's or PSD's mapping file now keeps the whole file name
(`hero.psd.rigcast.json`), and a mapping whose `kind` is `spine` or `live2d` is set aside with a warning. Regression
assertions: the detection test and the stdio render test.

### Watermark and licence

A package's `meta.watermark` is drawn with LivLiv's own exported drawing code over the visible part of the character
(a bust crop cuts the canvas, the corner mark is kept in frame). Checked with Kujira (`{"kind": "livliv", "center":
false}`): the corner logo is in the frame; the same package with the mark set to `none` has none. That second render
also differed slightly everywhere else (45.3 dB PSNR away from the mark); the cause was not found. The owner's-text mark
(`kind: "text"`) is implemented the same way but was not tested. `inspect_model` returns the package's `license` and
`author` under `info`. PSD imports carry no mark.

### Speed

Wall time of the demo script's `render_clip` (548 frames, WebM + preview over the demo background, `wipe-right`), one
run each, 1-minute load average 0.6 to 3.5:

| Size | Kyu Spine rig | Kyu PSD (cached) | Sena `.livliv` |
|---|---|---|---|
| 540x960 | 13.5 s | 10.4 s | 10.1 s |
| 1080x1920 | 25.5 s | 22.8 s | 24.5 s |

Single runs on a shared machine: read these as "about the same as Spine", not as a ranking. Earlier scratch numbers
(no load recorded) were 30-50 s, and 128-211 s under memory pressure.

## The all-MIT Kyu PSD

`makeKyuPsd(kyuDir, out?)` in `src/livliv.ts` (also `node scripts/make-kyu-psd.mjs [kyu folder] [out.psd]`) writes a
layered PSD of Kyu from the Kyu sample rig that `make_sample_rig` writes: every part cut from the atlas and put where
the rig's setup pose puts it, 26 layers named as artists name them (`face`, `eye_l`, `eye_l_closed`, `mouth_open`,
`front_hair` ...), alternate states as hidden layers, plus the merged picture. It needs only Node and ffmpeg (to read
`kyu.png`): no Spine runtime, no browser, no PSD library. It takes about 0.3 s. Default output: `<kyuDir>/psd/kyu.psd`,
in its own folder, beside a `LICENSE-kyu.txt` (MIT).

Checks: `ag-psd` reads it with the same 26 layer names, boxes, hidden flags and pixels as `ag-psd`'s own writer
produces from the same rig (0 differing layers); ffmpeg's PSD decoder reads its merged picture; LivLiv imports it with
score 92, 0 unmapped layers.

It is **not committed**: it is 4.73 MB, over the 2 MB limit for committed media, and is generated on demand instead.
RLE is the only compression LivLiv's PSD reader takes (ZIP is skipped); it brings the 15.9 MB of layer pixels to 3.35 MB
(the same byte count `ag-psd` writes) and the 8.4 MB merged picture to 1.37 MB, but the shaded hair and face layers keep
most of their size.

## Why the player is pinned at exactly 0.7.2

rigcast drives LivLiv's `runtime` entry (`Puppet`, `LivelyIdle`, `TalkMotion`, `ActionPlayer`) and rebuilds the
player's frame loop from it, so that Node, not the clock, decides every frame. That entry is outside LivLiv's
compatibility promise, and its `import` entry is marked experimental for 0.7.x. `package.json` therefore pins
`"@livliv-dev/player": "0.7.2"` (no caret); a different installed version gives a warning, and the PSD cache key holds
the version. Installed size: 909,397 bytes, no dependencies; its optional peers (`three`, `@pixiv/three-vrm`,
`@mediapipe/tasks-vision`) are not installed. `ag-psd` is a devDependency used only by a test. `npm audit`: 0
vulnerabilities.

## Limits

- VRM is not supported (LivLiv plays VRM through `three`; rigcast does not install it).
- PSD imports get at most `smile`, `laugh`, `shy`, `starry_eyes` and `puffed`; sad, angry and surprised need a package
  made in LivLiv's editor. Import quality depends on layer names (Kyu's scored 92/100).
- A PNGTuber's mouth is two pictures, so it opens and shuts rather than following the voice's level.
- Determinism holds per machine and GL backend (see above), not across them.
- Only the 0.7.2 runtime is supported; a LivLiv upgrade needs re-checking this page's numbers.
- `.k2d` and `.mbtk` imports are untested.
- Characters keep their own licences. LivLiv's featured characters have their own terms (some non-commercial) and are
  not part of this repository.

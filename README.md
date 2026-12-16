# rigcast-mcp

**Script in, transparent talking-host video out.** rigcast is an MCP server that has 2D characters perform a script:
one host, or two hosts bantering, with lip sync, per-line emotions and listener reactions.

<p align="center">
  <img src="docs/hero.gif" width="360" alt="Two sample hosts, Kyu and Tally, banter in Korean with English glosses. While one talks, the other mirrors a strong emotion and nods.">
</p>

<p align="center"><b>Sound on:</b> <a href="docs/hero.mp4">docs/hero.mp4</a> is the full 9:16 short, with a strip that marks each nod and mirrored emotion.</p>

```bash
npx -y github:4kwang17/rigcast-mcp doctor   # once: installs, checks Chrome, WebGL, ffmpeg
claude mcp add rigcast -- npx -y github:4kwang17/rigcast-mcp
```

Then ask: *"Make the rigcast sample mascot as a PSD in ~/kyu-psd, then render it saying '안녕! 반가워!' as a
bottom-right wipe."* That route needs no Spine or Live2D licence. Other clients: [Quick start](#quick-start).

Everything the two characters do in the clip above came from this one `render_dialogue` call (paths shortened):

```json
{
  "cast": [
    { "id": "kyu",   "name": "큐",   "model": "builtin:kyu" },
    { "id": "tally", "name": "탤리", "model": "builtin:tally" }
  ],
  "script": { "gap": 0.3, "lines": [
    { "speaker": "kyu",   "text": "안녕! 오늘은 탤리랑 둘이서 진행할게.", "audio": "voices/kyu1.wav", "motion": "wave" },
    { "speaker": "tally", "text": "헐, 진짜? 나도 나오는 거야?",          "audio": "voices/tally2.wav" },
    { "speaker": "kyu",   "text": "응. 대본 한 번이면, 둘이 주고받는 영상이 나와.", "audio": "voices/kyu3.wav" },
    { "speaker": "tally", "text": "와, 대박! 우리 진짜 방송 같다!",        "audio": "voices/tally6.wav" }
  ] },
  "layout": "duo-shorts", "background": "bg.png", "formats": ["webm", "preview"]
}
```

Only the wave on line 1 was set by hand. rigcast tagged the lines happy, surprised, neutral and surprised from its
Korean lexicon and punctuation. It generated 15 listener reactions: 3 mirrored emotions, 10 nods at sentence ends and
voice pauses, 1 release and 1 attentive. The call returned a transparent WebM, the preview MP4, one WAV, a
speaker-labelled SRT and a timeline JSON. [`scripts/make-duet-demo.mjs`](scripts/make-duet-demo.mjs) makes the call
and then burns into the preview the captions from that SRT (plus an English gloss) and, in the MP4, the strip drawn
from the timeline JSON; the GIF is cropped to the captions and the hosts. Repeated runs of the call on the build
machine gave identical frames (619 of 619 decoded-frame md5s), including a run from a fresh `npx` install.

## What it does

- **Characters in.** It takes Spine 3.8–4.3 rigs, [LivLiv](https://github.com/livliv-dev/player) packages
  (`.livliv`), layered PSDs and PNGTuber sets (closed/open/blink pictures). It also has two MIT sample hosts, Kyu and
  Tally. Live2D Cubism is wired in but has **never rendered a frame** (see [Live2D](#live2d-experimental)).
- **A script in.** Each line is `{text, audio?, emotion?, motion?, start?}`; one voice file plus an SRT also works.
  Each line gets an emotion from a rule-based Korean/Japanese/English lexicon. **Your own `emotion`, `motion` or
  `expression` always wins.** rigcast calls no LLM: the model in your MCP client writes the script and makes the
  calls, and rigcast is the deterministic default.
- **A performance.** Expressions switch per line, gestures play, the character blinks, and the lips follow the voice.
  The mouth opening comes from the voice's loudness envelope. Vowel shapes come from LPC formants, with the shares set
  by the line's text. Lines without audio take their lips from the text: Hangul, kana and English vowels.
- **Two hosts** (`render_dialogue`). The listener's lip-sync mouth stays shut while the partner talks. Fixed rules
  drive its reactions: it mirrors a strong partner emotion 0.3 s into the line, nods at sentence ends and voice pauses
  (at least 1.2 s apart), and lets go of a mirrored emotion 0.5 s after the line ends. The two hosts never overlap,
  and their blinks are kept at least 6 frames apart. The two hosts can be different kinds, for example a Spine rig
  and a PSD.
- **Video out.** WebM (VP9 with alpha) with Opus audio, QuickTime ProRes 4444 with alpha, a PNG sequence, and a
  preview MP4 over a colour, image, GIF or looping video. Every render writes a timeline JSON (line times, emotions,
  cues), plus the mixed WAV when the script has audio; dialogues add a speaker-labelled SRT.
- **Deterministic.** The animation clock is stepped once per frame, never by wall time. Blinks and idle choices are
  seeded. The same call gave the same frames on the same machine, GL backend and runtime versions, measured for the
  Spine, LivLiv and dialogue paths.
- **Long renders survive client timeouts.** A render that runs past `wait_s` (45 s by default) answers
  `{status: "running", job_id}`; `render_status` returns the result. An identical retry attaches to the running job
  instead of rendering twice.

## Why this exists, and what else is out there

Making a talking-character short usually means one of two routes. You keyframe a puppet in a GUI editor, or you
screen-record a live VTuber app and key out its background. An agent that has written the script still cannot hand it
to the character. rigcast is that hand-off: an MCP render primitive that turns a character you may use, plus a script
or voice files, into a deterministic transparent clip.

In GitHub and MCP Registry searches on 2026-12-17, no other MCP server was found that performs a script with an
existing 2D character and writes a transparent talking-host clip. That is a search result, not proof that none
exists. Nearby projects do parts of the job well. The star counts below are from the GitHub API on 2026-12-17; the
descriptions follow each project's own README, or its MCP Registry entry where it has no public repository.

| Project | What it does | What it does not do for this job |
|---|---|---|
| [ww-rm/SpineViewer](https://github.com/ww-rm/SpineViewer) (594 stars) | Spine viewer and exporter with a CLI (`SpineViewerCLI`); exports frames, GIF, MP4, WebM, MOV | plays animations you pick; no script, lip sync or per-line emotion |
| [Aloento/SuperSpineViewer](https://github.com/Aloento/SuperSpineViewer) (282) | loads and exports Spine skeletons | same: export, not performance |
| [lmmtrr/spive2d](https://github.com/lmmtrr/spive2d) (141) | Spine and Live2D viewer | a viewer app, not a script renderer |
| [RevStudio/Rev2D](https://github.com/RevStudio/Rev2D) (63) | its own `.r2d.json` rig format, built for agents: CLI + MCP server (18 tools), deterministic PNG / GIF / PNG-sequence renders | does not take existing Spine / PSD / PNGTuber characters or write alpha video with a voice track |
| [zeikar/iki](https://github.com/zeikar/iki) (114) | open puppet format with AI rigging, a WebGL runtime and an MCP package | the runtime leaves the mouth to your app; no offline video renderer |
| [livliv-dev/player](https://github.com/livliv-dev/player) (1,785) | Apache-2.0 2.5D character player with lip sync, PSD and PNGTuber import | no video exporter; rigcast uses it for its licence-free path |
| [livliv-dev/stage](https://github.com/livliv-dev/stage) (97) | live AI VTuber stage for up to 30 characters, MP4 recording, characters alone through OBS | live and LLM-driven, not scripted line playback into an alpha file |
| [dikmri/zundamon-video](https://github.com/dikmri/zundamon-video) (1) | Claude Code skill for 掛け合い explainer videos with VOICEVOX and mouth flaps | Windows-only, opaque MP4, no MCP |
| [Open-LLM-VTuber](https://github.com/Open-LLM-VTuber/Open-LLM-VTuber) (15,310), [moeru-ai/airi](https://github.com/moeru-ai/airi) (52,399) | real-time AI companions with Live2D / VRM avatars | real-time apps, not offline renders of a script |
| MCP Registry: `com.puppetry/mcp-server`, `io.github.freelipsync/freelipsync`, `ai.bithuman/characters` | talking (or singing) clips from a photo, image or video plus a script or audio | generated through each vendor's API or hosted endpoint, not a character you supply played back on your machine |
| MCP Registry: `app.agent2x/agent2avatar`, `io.github.Graphyti/graphyti-characters` | lip-synced 3D characters (a VRM avatar; Blender rigs) | 3D; no Spine, PSD or PNGTuber characters |
| Adobe Character Animator, Reallusion Cartoon Animator | PSD puppets, audio lip sync, transparent export | paid desktop GUIs; not headless or callable by an agent |

rigcast's claim is the combination: MCP, characters you already have (or licence-free ones), voice-driven
performance with listener reactions, and deterministic alpha output. It does not claim any single part is first.

## Quick start

You need **Node 22+** (tested on 22 and 26), **ffmpeg** on `PATH` (with `libvpx-vp9`, `prores_ks` and `libx264`)
and **Google Chrome**. Without Chrome, run `npx -y github:4kwang17/rigcast-mcp install-browser` to get Playwright's
Chromium. No GPU is needed: without WebGL on the GPU, rigcast falls back to SwiftShader, which is slower.

```bash
npx -y github:4kwang17/rigcast-mcp doctor   # fills the npx cache, checks Chrome, WebGL and ffmpeg
```

Run `doctor` once before adding the server. The first `npx` launch downloads the package and its dependencies, and
that can take longer than Claude Code's 30 s server-startup timeout (`MCP_TIMEOUT`, per the
[Claude Code environment variable reference](https://code.claude.com/docs/en/env-vars)): with an empty npm cache,
`doctor` took 31 s on the build machine. You can also start Claude Code with a higher limit, e.g.
`MCP_TIMEOUT=120000 claude`.

**Claude Code**

```bash
claude mcp add rigcast -- npx -y github:4kwang17/rigcast-mcp
```

**Claude Desktop** (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "rigcast": {
      "command": "npx",
      "args": ["-y", "github:4kwang17/rigcast-mcp"],
      "env": { "RIGCAST_OUT_DIR": "/Users/you/rigcast-renders" }
    }
  }
}
```

**Cursor** (`~/.cursor/mcp.json` or `.cursor/mcp.json` in a project) uses the same shape: `{"mcpServers": {"rigcast":
{"command": "npx", "args": ["-y", "github:4kwang17/rigcast-mcp"]}}}`. This was not tested inside Cursor.

Outputs go to `out_dir`, else `$RIGCAST_OUT_DIR`, else `~/rigcast-renders`. Paths may start with `~/`. When the host
starts the server in `/` or another read-only folder, relative outputs go under the default folder.

## Gallery

Each picture is real output of the call shown. The calls were made by the scripts named, not by an LLM session; the
prompts show how you would ask for the same thing.

**Two hosts, one call.** The hero above.
*"Render a dialogue with builtin:kyu and builtin:tally from these four voice files; Kyu waves on the first line."*
The listener rules are in [docs/features/duet.md](docs/features/duet.md).

**PSD in, clip out, no Spine or Live2D code.**
*"Make the sample mascot as a PSD and render lines 2 and 3 of my script with it."*

<img src="docs/features/livliv-kyu-psd.gif" width="270" alt="Kyu drawn from a layered PSD, talking over a checkerboard">

`make_sample_rig {kind: "psd"}` writes Kyu as a 26-layer PSD (all MIT). `render_clip` plays it through
`@livliv-dev/player` (Apache-2.0). On this path 0 of 22 logged renders loaded a Spine, Live2D or Cubism file.
The PSD importer creates no sad, angry or surprised expression, so those lines fall back with a warning.
Details: [docs/features/livliv.md](docs/features/livliv.md).

**A corner host with a voice track.**
*"Put Kyu in the bottom-right corner reading these four voice lines, waving on the first and nodding on the last."*

<img src="docs/demo.gif" width="270" alt="Kyu talking in the bottom-right corner of a 9:16 short with changing expressions">

One `render_clip` call from [`scripts/make-demo.mjs`](scripts/make-demo.mjs) (sound: [docs/demo.mp4](docs/demo.mp4)).
It was rendered with version 0.1.0; the current version differs only in the mouth's vowel shapes, on 263 of 548
frames, all inside the mouth (see [docs/features/first-try.md](docs/features/first-try.md#the-core-is-unchanged)).

**Seven emotions, one `render_still` each.**

<img src="docs/emotions.png" alt="Kyu in seven emotions: neutral, happy, surprised, sad, angry, embarrassed, thinking">

**The alpha is real.** A frame decoded from the hero's WebM with the libvpx decoder, over a checkerboard. `ffprobe`
reports `codec_name=vp9`, `pix_fmt=yuv420p` and `TAG:alpha_mode=1`; ffmpeg's built-in VP9 decoder keeps alpha as
side data, so decode with `-c:v libvpx-vp9` to get `yuva420p`.

<img src="docs/hero-alpha.png" width="400" alt="Both hosts decoded from the transparent WebM, over a checkerboard">

## Tools

| Tool | What it does | Returns |
|---|---|---|
| `list_presets` | presets, output formats, emotion labels, character formats, mapping format | JSON |
| `inspect_model` | loads a character and lists what it has (Spine animations / slots / bones; LivLiv expressions, licence, author, watermark; Live2D parameters / expressions / motions); proposes a mapping; `save_mapping` writes it | JSON + thumbnail image |
| `analyze_script` | dry run: timing, language, emotion per line with the matched cues, what each line will trigger | JSON |
| `render_clip` | one character performing a script → WebM / MOV / PNG / preview + WAV + timeline | paths, timing, warnings (or `{status: "running", job_id}`) |
| `render_dialogue` | two hosts, one script, one clip, with listener reactions → the same formats + SRT | paths, cast, reactions, thumbnail (or `running`) |
| `render_status` | waits for a `render_clip` / `render_dialogue` job | the finished result, or `running` with progress and ETA |
| `render_still` | one frame (emotion, mouth shape, time) to check framing or a mapping | image + PNG path |
| `make_sample_rig` | writes Kyu: `kind: "spine"` (default, Spine 4.2 + mapping) or `kind: "psd"` (layered PSD) | file paths |

The CLI has the same functions: `rigcast-mcp render job.json`, `dialogue job.json`, `still job.json`,
`inspect <model>`, `sample-rig <dir> [--psd]`, `doctor`.

### Script

```json
{
  "lines": [
    { "text": "오늘은 새 이벤트 소식이야!", "audio": "~/voice/1.wav", "motion": "wave" },
    { "text": "근데… 보상이 좀 아쉽네.", "emotion": "sad", "intensity": 0.6 },
    { "text": "そう来たか！", "start": 9.5 }
  ],
  "lang": "auto", "gap": 0.35, "lead_in": 0.4, "tail": 0.6, "trim_silence": true
}
```

- A line with `audio` lasts as long as its audio (silence trimmed unless `trim_silence: false`); the audio is mixed
  into the output and drives the lips.
- A line without audio lasts `duration` seconds, or an estimate from its syllables; its lips follow the text.
- `{ "audio": "all.wav", "srt": "subs.srt" }` takes the line times from the SRT and the lips from the one track.
- Emotions: `neutral happy sad angry surprised embarrassed thinking`. If a character has no mapping for one, it falls
  back (embarrassed → happy, surprised → happy, angry → sad, thinking → neutral) with a warning.

### Mapping file

`inspect_model` proposes one; save it next to the model (`<model>.rigcast.json`, or `<file>.rigcast.json` for a PSD or
package, e.g. `hero.psd.rigcast.json`) or pass it as `mapping`. A Spine rig whose tracks follow the memorial-lobby
naming (`Talk_xx_A` gestures, `Talk_xx_M` mouth tracks) might look like this. The naming heuristic was tested on
synthetic names only, so check yours with `inspect_model` and `render_still`:

```json
{
  "idle": "Idle_01",
  "emotions": {
    "happy":     { "animation": "Talk_02_A", "track": 1, "loop": false },
    "surprised": { "animation": "Talk_03_A", "track": 1, "loop": false }
  },
  "motions": { "nod": { "animation": "Talk_01_A", "track": 2 } },
  "mouth": { "mode": "animation", "animation": "Talk_01_M", "track": 4, "style": "alpha" },
  "blink": { "animation": "Eye_Close_01", "track": 3, "interval": [2.5, 5.5] },
  "hideSlots": ["BG", "BG_Light"],
  "crop": 0.6
}
```

LivLiv / PSD / PNGTuber characters use LivLiv's standard expression ids (happy → `smile` or `laugh`, embarrassed →
`shy`, angry → `angry` or `puffed`, `sad`, `surprised`), and a line's `motion` can be `nod`, `shake`, `tilt`, `hop`
or `shy`. Other Spine keys: `skin`, `pma`, `frame`, `defaultMix`, mouth `attachment` mode
`{slot, half, open, closed, vowels}` and mouth `bone` mode `{bone, property, min, max}`.

### Long renders

The MCP TypeScript SDK gives up on a request after 60 s by default, and a 1080x1920 render can take longer. Each
render therefore runs as a job in the server process:

- `render_clip` and `render_dialogue` wait up to `wait_s` seconds (default 45, at most 600). A render that finishes
  in time returns its result, exactly as before. A longer one answers `{status: "running", job_id, progress, eta_s}`,
  and `render_status {job_id}` waits again.
- While waiting, the server sends a progress notification about every 2 s when the client asks for them.
- An identical call (same arguments, unchanged input files) attaches to the running or finished job.
- One render runs at a time (`RIGCAST_MAX_JOBS` raises this). Jobs are kept for 30 minutes and are lost when the
  server restarts. There is no cancel tool yet.

Measured: a 53.8 s, 12-line 1080x1920 clip with the SDK's default timeout failed with `-32001` at 60.0 s on 0.1.0.
Now it comes back through `render_status` at 90.6 s, with 47 progress notifications on the way. See
[docs/features/first-try.md](docs/features/first-try.md).

## Characters and licences

| Format | Plays through | What you should know | Verified here |
|---|---|---|---|
| Spine 3.8 / 4.0 / 4.1 / 4.2 / 4.3 (`.skel` / `.json` + `.atlas`) | Esoteric's official `spine-webgl` runtimes (npm; 3.8 fetched on first use) | The [Spine Runtimes License](https://esotericsoftware.com/spine-runtimes-license) asks **each user to hold a Spine Editor licence**. That includes rendering the Kyu and Tally sample rigs. | spineboy 3.8–4.3; Kyu: all emotions, gestures, three mouth modes |
| LivLiv package (`.livliv` or its folder) | `@livliv-dev/player` 0.7.2, Apache-2.0 | The character keeps its own licence; `inspect_model` echoes it and a package's watermark is drawn | LivLiv featured packages (local tests only, never committed); Kujira showed 7/7 emotions at line midpoints |
| Layered PSD | LivLiv's PSD importer (once, cached), then the player | Gets `smile`, `laugh`, `shy`, `starry_eyes` and `puffed` at most; about 4 of 7 emotions | the Kyu PSD: deterministic, lip sync follows the voice |
| PNGTuber set (`*closed.png`, `*open.png`, optional `*blink*.png`) | LivLiv's body player | The mouth is a two-picture swap; emotions change nothing | a Kyu PNGTuber set |
| Live2D Cubism (`.model3.json`) | pixi-live2d-display (Cubism 4 framework) + Cubism Core you fetch | experimental | **never rendered**, see below |

`make_sample_rig {kind: "psd"}` (CLI: `sample-rig <dir> --psd`) is the licence-free way to try rigcast. Only use
characters you have the right to use: rigcast and this repository contain no game assets.

### Live2D (experimental)

Cubism Core is proprietary, so rigcast never ships or fetches it on its own. If you accept the
[Live2D Proprietary Software License Agreement](https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html),
run `npx -y github:4kwang17/rigcast-mcp fetch live2d-core --accept-live2d-license`, or set `RIGCAST_CUBISM_CORE` to
your own copy. Because that licence decision belongs to the user, **no Live2D frame has been rendered in testing**.
Only the mapping proposal was checked on the Haru sample. A code review found four defects that will need fixing once
it can be tested:

1. The plugin's motion sound and `motionSync` are left on.
2. The model's internal `lipSync` is left on.
3. Idle motions load without being awaited, which may break determinism.
4. The model is not reset after the 3 measuring steps.

The bundled framework is Cubism 4, so Cubism 5-only features may not render.

## What has been verified

On one Linux machine (20 cores, Intel iGPU through ANGLE, Chrome via Playwright, ffmpeg 8), 2026-12-17. "Load" is
the 1-minute load average from `uptime`.

| Check | Result |
|---|---|
| Tests | `npm test`: 35 of 35 pass as CI runs them: fresh clone, Node 22, `npm ci`, SwiftShader (127 s at load 150; the GPU run of the earlier 34 took 34 s). Rule tests, one regression test per bug found, one stdio end-to-end smoke test, small stdio and in-process renders |
| Spine determinism | the single-host demo call: 548 frames, decoded-frame md5 list identical across runs |
| LivLiv determinism | Kyu PSD: 2 runs identical, 548/548 frames unique; under SwiftShader the frames differ from the GPU render (0/548 identical, 43.1 dB PSNR), so determinism is per GL backend |
| Dialogue | the hero call: 2 runs identical (619/619 frames unique). On three test scripts ([duet.md](docs/features/duet.md#the-claim-and-how-it-was-tested)): listener lip-sync mouth ≤ 0.05 on 100% of partner-line frames; every mirrored emotion on its target frame (+0.3 s); blink onsets ≥ 6 frames apart |
| Mixed cast | Spine Kyu + the Kyu PSD in one `render_dialogue`, server started in `/`: 2 runs identical, 308/308 unique frames, VP9 `alpha_mode=1` |
| Lip sync on screen (LivLiv) | Pearson r between mouth opening and mouth-region pixel change: PSD 0.767, `.livliv` 0.607, PNGTuber 0.457 |
| Vowels | synthetic あいうえお: 0.917 per-frame accuracy (0.267–0.483 in 0.1.0). With wrong line text the vowels follow the text: on real speech, vowel accuracy is not measured |
| First run | missing ffmpeg → error with install commands in 0.007 s (0.1.0 hung); `~/kyu` from a server in `/` → `$HOME/kyu` (0.1.0: `EACCES`); MP4 / GIF backgrounds loop (0.1.0: ffmpeg exit 8) |
| Distribution | `npx -y` from a fresh git clone with an empty npm cache, driven over stdio by the SDK client from `/`: `doctor` in 31 s; spineboy 3.8, 4.0, 4.1, 4.2 and 4.3 (`.skel` and `.json`) each rendered; the hero call gave the build machine's frames (619/619 md5s) |

Speed, 1080x1920, WebM + preview: the 18.3 s single-host demo took 25.4 s on 0.1.0 (load 0.5) and 27.3 s on this
version (load 5.2); the 20.6 s two-host hero took 39.6 s (load 4.6). A dialogue costs about 1.15x a single-host render of the same size and length, with a lower
peak memory, because the hosts render one after the other (measured in
[docs/features/duet.md](docs/features/duet.md#memory-and-cost)).

## FAQ

**Do I need a Spine licence?** To render Spine rigs, the Spine Runtimes License expects each user to have one, even
for the Kyu sample. The PSD, PNGTuber and `.livliv` routes do not load any Spine code.

**Can I use characters from a game?** Only if you have the rights. rigcast renders what you point it at and adds no
rights to it.

**Why did my render answer "running"?** It ran past `wait_s`. Call `render_status` with the `job_id`, or call the
same thing again: an identical call attaches to the same job.

**Will the WebM / MOV import into my editor?** The files are standard (VP9 with `alpha_mode=1`, ProRes 4444 with
alpha). Importing them into specific editors (CapCut, Premiere, Resolve, Final Cut, Remotion) has not been tested. For
an editor without alpha support, render the preview over a key colour such as `"background": "#00b140"`.

**Does it call an AI model?** No. Your MCP client's model writes the lines and can pass `emotion`, `motion`,
`expression` and `reaction` per line. rigcast's own choices are fixed rules.

**Captions?** Every render writes a timeline JSON, and dialogues add a speaker-labelled SRT. rigcast does not burn
captions; use ffmpeg, as `scripts/make-duet-demo.mjs` does, or the sibling
[telop-mcp](https://github.com/4kwang17/telop-mcp) for styled captions.

**Is the output the same on every machine?** No: it is the same for the same call on the same machine and GL backend.
The GPU and SwiftShader give slightly different pixels.

## Limitations

- **Live2D has never rendered a frame**, and has four known defects (above).
- Vowel shapes from audio follow the line's text by design; wrong text gives wrong vowels. Accuracy on real speech
  is not measured. The emotion lexicon is small and literal: sarcasm and context are the caller's job.
- A PSD gets about 4 of 7 emotions; a PNGTuber shows none and has an open/closed mouth only.
- `render_dialogue` takes exactly two hosts. Its listener rules are fixed heuristics, and no viewers have rated them.
  On LivLiv and Live2D hosts, blinks come from the runtime's idle motion and are not kept apart.
- Rigs whose idle pose includes a background need `hideSlots` or `frame`. Spine 3.7 and older are not supported.
- Each call starts a fresh headless Chrome (about 1–2 s). ProRes 4444 files are large (about 20 MB/s at 1080x1920).
- Jobs are lost when the server restarts, and there is no cancel tool.

## License

MIT for rigcast's code, the Kyu and Tally sample characters and the images in `docs/`. What you install or fetch keeps
its own terms: the Spine runtimes (each user needs a Spine Editor licence), LivLiv Player (Apache-2.0, NOTICE
included) and Live2D Cubism Core (proprietary; fetched only after you accept). The demo **voices** are
[KRAFTON Raon-Speech-9B](https://huggingface.co/KRAFTON/Raon-Speech-9B) output (default voice, CC-BY-NC-4.0), so the
demo audio is for non-commercial use. Details: [THIRD_PARTY.md](THIRD_PARTY.md).

## Development

```bash
npm install && npm run build
npm test                                       # rule tests + stdio smoke test + small renders (needs Chrome, ffmpeg)
node scripts/fetch-test-models.mjs             # spineboy 3.8-4.3 into .cache/test-models (gitignored)
node scripts/make-duet-demo.mjs <voice dir>    # rebuild docs/hero.* and docs/social-preview.png
```

`dist/` is committed so `npx github:...` needs no build step; run `npm run build` before committing. See
[CONTRIBUTING.md](CONTRIBUTING.md) and [CHANGELOG.md](CHANGELOG.md).

| Variable | Meaning |
|---|---|
| `RIGCAST_OUT_DIR` | default output folder (else `~/rigcast-renders`) |
| `RIGCAST_CHROME` | Chrome/Chromium binary |
| `RIGCAST_GL` | `gpu` or `swiftshader` (default: try the GPU through ANGLE, fall back to SwiftShader) |
| `RIGCAST_MAX_JOBS` | renders that may run at once (default 1) |
| `RIGCAST_CUBISM_CORE` | path to your own `live2dcubismcore.min.js` |
| `RIGCAST_CACHE_DIR` | runtime, PSD-import and sample-host cache (default `~/.cache/rigcast-mcp`) |
| `RIGCAST_FFMPEG` | ffmpeg binary (`RIGCAST_FFPROBE` is used by the tests only) |

---

## 한국어

**rigcast**는 대본을 2D 캐릭터에게 연기시켜 배경이 투명한 영상으로 렌더링하는 MCP 서버입니다. 진행자 한 명(`render_clip`)도,
두 명의 만담(`render_dialogue`)도 됩니다. 대사마다 감정을 붙이고(한/일/영 규칙 기반, 호출 측 지정이 우선), 표정과
제스처를 바꾸고, 음성이나 텍스트로 립싱크합니다. 출력은 WebM(VP9 알파), ProRes 4444, PNG 시퀀스, 미리보기 MP4이고,
WAV, 타임라인 JSON, (대화일 때) 화자 이름이 붙은 SRT를 함께 만듭니다.

- 설치: `claude mcp add rigcast -- npx -y github:4kwang17/rigcast-mcp` (Node 22+, ffmpeg, Chrome 필요). 첫 실행 전에
  `npx -y github:4kwang17/rigcast-mcp doctor`를 한 번 돌려 두면 시작 시간 초과를 피할 수 있습니다.
- 라이선스 걱정 없이 써 보려면 `make_sample_rig {kind: "psd"}`로 샘플 "큐"를 PSD로 만드세요. PSD, PNGTuber, `.livliv`는
  LivLiv Player(Apache-2.0)로 재생되며 Spine이나 Live2D 코드를 전혀 불러오지 않습니다.
- 대화 모드에서는 듣는 쪽이 고정 규칙으로 반응합니다. 상대의 강한 감정을 0.3초 뒤에 따라 하고, 문장 끝과 쉼에서 1.2초
  이상 간격으로 끄덕이며, 상대의 줄이 끝나고 0.5초 뒤에 따라 한 감정을 풉니다. 두 캐릭터는 종류가 달라도 됩니다(예: Spine + PSD).
- 같은 호출은 같은 기기와 같은 GL 백엔드에서 같은 프레임을 냈습니다(Spine, LivLiv, 대화 경로에서 측정).
- 긴 렌더는 작업(job)으로 돌아갑니다. `wait_s`(기본 45초)를 넘기면 `{status: "running", job_id}`로 답하고,
  `render_status`로 결과를 받습니다.
- 주의: Spine 런타임은 사용자마다 Spine 에디터 라이선스가 필요합니다(샘플 Kyu/Tally의 Spine 리그 포함).
  **Live2D는 연결만 되어 있고 아직 한 프레임도 렌더링 검증을 하지 않았습니다.** 데모 음성은 Raon-Speech-9B(CC-BY-NC-4.0)입니다.
  게임 리소스는 저장소에 넣지 않으며, 쓸 권리가 있는 캐릭터로만 사용하세요.

## 日本語

**rigcast** は、台本を 2D キャラクターに演じさせて背景が透明な動画に書き出す MCP サーバーです。ホスト一人
(`render_clip`)でも、二人の掛け合い(`render_dialogue`)でも使えます。台詞ごとに感情を判定し(日・韓・英のルール
ベース。呼び出し側の指定が優先)、表情とジェスチャーを切り替え、音声またはテキストで口パクします。出力は
WebM(VP9 アルファ)、ProRes 4444、PNG 連番、プレビュー MP4 で、WAV、タイムライン JSON、(掛け合いでは)話者名付きの
SRT も書き出します。

- 導入: `claude mcp add rigcast -- npx -y github:4kwang17/rigcast-mcp`(Node 22+、ffmpeg、Chrome が必要)。最初に
  `npx -y github:4kwang17/rigcast-mcp doctor` を一度実行しておくと、起動タイムアウトを避けられます。
- ライセンスを気にせず試すなら `make_sample_rig {kind: "psd"}` でサンプルの「キュー」を PSD として書き出してください。
  PSD、PNGTuber、`.livliv` は LivLiv Player(Apache-2.0)で再生され、Spine や Live2D のコードは一切読み込みません。
- 掛け合いでは、聞き手が固定のルールで反応します。相手の強い感情を 0.3 秒後に真似し、文末や間で 1.2 秒以上あけて
  うなずき、相手のセリフが終わって 0.5 秒後に真似た感情を戻します。二人のキャラクターは種類が違っても構いません(例: Spine + PSD)。
- 同じ呼び出しは、同じマシン・同じ GL バックエンドで同じフレームになりました(Spine、LivLiv、掛け合いの各経路で計測)。
- 長いレンダリングはジョブとして動きます。`wait_s`(既定 45 秒)を過ぎると `{status: "running", job_id}` を返すので、
  `render_status` で結果を受け取ります。
- 注意: Spine ランタイムは利用者ごとに Spine Editor ライセンスが必要です(サンプルの Kyu/Tally の Spine リグも含む)。
  **Live2D は組み込み済みですが、まだ 1 フレームもレンダリング検証していません。** デモ音声は Raon-Speech-9B(CC-BY-NC-4.0)です。
  ゲームのリソースはリポジトリに含めていません。権利のあるキャラクターでご利用ください。

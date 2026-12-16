# rigcast-mcp

<p align="center">
  <img src="docs/demo.gif" width="360" alt="Kyu, rigcast's sample mascot, talking in the bottom-right corner of a 9:16 short with changing expressions">
</p>

**Sound on: [docs/demo.mp4](docs/demo.mp4).** Kyu (큐), rigcast's own sample rig, hosts a 9:16 short from the corner:
happy and waving, surprised, sad, happy again and nodding, with lip sync from the voice track.
The character itself is rendered as a transparent WebM; the preview MP4 lays it over a backdrop image
(`background`), and the captions were burned in afterwards.

It was rendered by this single `render_clip` call (paths shortened), made by [`scripts/make-demo.mjs`](scripts/make-demo.mjs),
which then burns captions in with ffmpeg from the timeline JSON the call returns:

```json
{
  "model": "examples/kyu/kyu.json",
  "preset": "wipe-right", "placement": { "height": 0.44 },
  "formats": ["webm", "preview"], "background": "bg.png",
  "script": { "lead_in": 0.3, "gap": 0.3, "tail": 0.5, "lines": [
    { "text": "안녕! 나는 큐야. 코드만으로 움직이는 숏츠 진행자!", "audio": "line1.wav", "motion": "wave" },
    { "text": "헐, 배경이 진짜 투명하다고?", "audio": "line2.wav" },
    { "text": "렌더가 끝나면 나 혼자 남는 거야? 좀 슬프다.", "audio": "line3.wav" },
    { "text": "괜찮아! 편집기에 바로 올리면 되니까!", "audio": "line4.wav", "motion": "nod" }
  ] }
}
```

No emotions were passed: rigcast tagged the lines happy / surprised / sad / happy from its Korean lexicon and punctuation.
Voice: [KRAFTON Raon-Speech-9B](https://huggingface.co/KRAFTON/Raon-Speech-9B), default voice (CC-BY-NC-4.0).

<p align="center"><img src="docs/emotions.png" alt="Kyu in seven emotions: neutral, happy, surprised, sad, angry, embarrassed, thinking"></p>
<p align="center"><sub>neutral · happy · surprised · sad · angry · embarrassed · thinking (one <code>render_still</code> each)</sub></p>

<img src="docs/alpha-check.png" width="270" align="right" alt="A frame decoded from the WebM, over a checkerboard">

The WebM really carries alpha. On the right, a frame decoded from it (with the libvpx decoder) over a checkerboard. `ffprobe` on the file:

```
codec_name=vp9  width=1080  height=1920  pix_fmt=yuv420p  TAG:alpha_mode=1
```

(ffmpeg's native VP9 decoder reports `yuv420p` and keeps the alpha plane as side data. Decode with `-c:v libvpx-vp9` to get `yuva420p`.)

<br clear="right">

## What it does

Tools like BA-Spine-Viewer or Live2D desktop pets only show a model. rigcast turns a character file and a script into
a transparent clip you can drop into Remotion, CapCut, Premiere or Resolve, with no manual keyframing.

- **Loads rigs in headless Chrome + PixiJS.** Spine `.skel` / `.json` + `.atlas`: rigcast reads the editor version from
  the file and loads the matching official `spine-webgl` runtime (3.8, 4.0, 4.1, 4.2, 4.3). Live2D Cubism 4/5
  `.model3.json` / `.moc3` uses pixi-live2d-display. You fetch Live2D Cubism Core yourself after accepting its license.
- **Script → performance.** Lines `[{text, audio?, emotion?, motion?, start?}]`, or one audio file plus an SRT.
  Each line gets an emotion from a rule-based KR/JP/EN lexicon (laughter/crying marks, emoji, negation, then punctuation).
  **Your own `emotion` / `motion` / `expression` always wins**: the MCP client's model makes the calls, rigcast does
  the deterministic default.
- **Lip sync** from the decoded voice PCM: an RMS envelope with attack/release and a small lead, plus a rough vowel
  shape from spectral bands, read relative to the voice's own range. Without audio it reads the vowels from the text instead: Hangul jamo, kana rows, English
  vowel groups, with lips closing on ㅁ/ㅂ/ㅍ.
  Drives Live2D `ParamMouthOpenY` / `ParamMouthForm`, or Spine through a mouth slot (per-vowel attachments),
  a mouth animation track (faded by the envelope, as Blue Archive-style `Talk_01_M` tracks need) or a bone.
- **Deterministic offline rendering.** The animation clock is stepped per frame, never by `requestAnimationFrame`.
  Blink timing and idle choice are seeded. Frames are snapshotted, PNG-encoded in a worker pool (which converts the
  canvas' premultiplied alpha back to straight alpha) and streamed in order into one ffmpeg.
- **Outputs:** WebM VP9 + alpha (`yuva420p`) with Opus audio, ProRes 4444 `.mov` + alpha with PCM audio, a PNG
  sequence, and a preview MP4 over a colour, an image or a checkerboard. It also writes the mixed WAV and a timeline
  JSON (line times, emotions, cues) for captions.
- **Framing presets:** `shorts-full`, `shorts-bust`, `wipe-right`, `wipe-left` (corner host), `wipe-tile` (3:4 tile
  to place yourself), `square`, or any size with your own scale / crop / anchor / margins.
- **Model mapping** (`<model>.rigcast.json`): `inspect_model` proposes one from animation / expression names (idle,
  talk, smile, angry, sad, surprise, mouth, `Talk_xx_M`, `Talk_xx_A`...). For Live2D expressions with opaque names
  like `F03`, it reads what each expression does to standard parameters (eye smile, brows, cheek, tears).

### What has been verified

| | Status |
|---|---|
| Spine 3.8, 4.0, 4.1, 4.2, 4.3 | Esoteric's `spineboy` example (binary `.skel`; 3.8 also `.json`) renders with alpha, lip sync through its mouth slot |
| Kyu (Spine 4.2 JSON, MIT) | full clips with per-line audio, SRT + single audio, all 7 emotions, gestures, blink; WebM / MOV / PNG / preview |
| Mouth modes | attachment (per vowel), animation (alpha and scrub), bone: each checked on Kyu |
| MCP over stdio | official SDK client: list tools, `make_sample_rig`, `render_clip`, `render_still`, `analyze_script`, also from the `npm pack` tarball through `npx` |
| **Live2D** | **implemented but not render-tested yet**: testing needs Cubism Core, and that download needs *your* license acceptance. The mapping proposal was checked on the Haru sample (F05 happy, F03 angry, F04 sad, F06 surprised, F07 embarrassed). |

Speed on the dev machine (20-core laptop, Intel iGPU through ANGLE): the 18 s 1080x1920 demo, WebM + preview, took about 50 s
when the machine was idle and about 2 minutes while other heavy jobs were running.

## Quick start

You need **Node 20+**, **ffmpeg/ffprobe** on `PATH` (with `libvpx-vp9`, `prores_ks`, `libx264`), and **Google Chrome**.
If you don't have Chrome, run `npx -y github:4kwang17/rigcast-mcp install-browser` to get Playwright's Chromium.

```bash
npx -y github:4kwang17/rigcast-mcp doctor        # checks Chrome, WebGL, ffmpeg encoders, runtimes
```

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

No character yet? Ask for the sample: *"Make the rigcast sample rig in ~/kyu, then render it saying '안녕! 반가워!' as a
bottom-right wipe."* The client calls `make_sample_rig`, then `render_clip`.

### Live2D: Cubism Core (one-time, your decision)

Cubism Core is proprietary, so rigcast never ships it. Read the
[Live2D Proprietary Software License Agreement](https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html).
If you agree, run:

```bash
npx -y github:4kwang17/rigcast-mcp fetch live2d-core --accept-live2d-license
# or use your own copy:  RIGCAST_CUBISM_CORE=/path/to/live2dcubismcore.min.js
```

The file goes to `~/.cache/rigcast-mcp/runtimes/live2d/`. The Spine 3.8 runtime is fetched from the official repository
the first time you need it (`fetch spine-3.8` does it ahead of time). Spine 4.x runtimes come in as npm dependencies.

## Tools

| Tool | What it does | Returns |
|---|---|---|
| `list_presets` | presets, formats, emotion labels, supported Spine versions, mapping format | JSON |
| `inspect_model` | loads a Spine/Live2D model, lists animations / skins / slots+attachments / bones (Spine) or parameters / expressions / motions (Live2D), detects premultiplied alpha, proposes a mapping; `save_mapping` writes it next to the model | JSON + thumbnail image |
| `analyze_script` | dry run: timing, language, emotion per line with the matched cues, the animation/expression each line will trigger | JSON |
| `render_clip` | the render: emotion switching, gestures, blink, lip sync → WebM alpha / ProRes 4444 / PNG / preview MP4 + WAV + timeline | file paths, timing, warnings |
| `render_still` | one frame (emotion, mouth shape, time) to check framing or a mapping | image (over a checkerboard) + PNG path |
| `make_sample_rig` | writes Kyu (Spine 4.2 JSON + atlas + PNG + mapping), MIT | file paths |

The same functions are on the command line: `rigcast-mcp render job.json`, `still job.json`, `inspect <model>`, `sample-rig <dir>`.

## Script

```json
{
  "lines": [
    { "text": "오늘은 새 이벤트 소식이야!", "audio": "/abs/voice1.wav", "motion": "wave" },
    { "text": "근데… 보상이 좀 아쉽네.", "emotion": "sad", "intensity": 0.6 },
    { "text": "そう来たか！", "start": 9.5 }
  ],
  "lang": "auto", "gap": 0.35, "lead_in": 0.4, "tail": 0.6, "trim_silence": true
}
```

- A line with `audio` lasts as long as the audio (leading/trailing silence trimmed unless `trim_silence: false`), is
  mixed into the output track, and drives the lips.
- A line without audio lasts `duration` seconds or an estimate from its syllables, and its lips follow the text.
- `{ "audio": "all.wav", "srt": "subs.srt" }` takes the times from the SRT and the lips from the single track.
- `emotion`: `neutral happy sad angry surprised embarrassed thinking`. Unmapped emotions fall back
  (embarrassed → happy, surprised → happy, angry → sad, thinking → neutral).

## Mapping file

`inspect_model` proposes this; save it as `<model>.rigcast.json` or pass it as `mapping`. A Spine rig in the Blue Archive
memorial-lobby style might look like this. Names vary per rig, so check them with `inspect_model` / `render_still`:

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

Live2D:

```json
{
  "emotions": {
    "neutral": { "expression": null },
    "happy": { "expression": "F05", "motion": { "group": "TapBody", "index": 0 } },
    "sad": { "expression": "F04" }
  },
  "mouth": { "mode": "parameter", "openParam": "ParamMouthOpenY", "formParam": "ParamMouthForm" }
}
```

Other keys: `skin`, `pma` (override premultiplied-alpha detection), `frame` (bounds override in model units),
`defaultMix`, mouth `attachment` mode `{slot, half, open, closed, vowels: {a, i, u, e, o}}`, and mouth `bone` mode
`{bone, property, min, max}`.

## Environment

| Variable | Meaning |
|---|---|
| `RIGCAST_OUT_DIR` | default output folder (else `~/rigcast-renders`) |
| `RIGCAST_CHROME` | Chrome/Chromium binary to use |
| `RIGCAST_GL` | `gpu` or `swiftshader` (default: try the GPU through ANGLE, fall back to SwiftShader) |
| `RIGCAST_CUBISM_CORE` | path to your own `live2dcubismcore.min.js` |
| `RIGCAST_ACCEPT_LIVE2D_LICENSE=1` | same as `--accept-live2d-license` for `fetch live2d-core` |
| `RIGCAST_CACHE_DIR` | runtime cache (default `~/.cache/rigcast-mcp`) |
| `RIGCAST_FFMPEG`, `RIGCAST_FFPROBE` | ffmpeg / ffprobe binaries |

## Development

```bash
npm install && npm run build
node scripts/fetch-test-models.mjs            # spineboy 3.8-4.3 into .cache/test-models (gitignored)
node scripts/fetch-test-models.mjs --live2d --accept-live2d-license   # + Live2D "Haru"
npm test                                      # rule tests + one stdio end-to-end render
node scripts/make-demo.mjs <folder with line1-4.wav>   # rebuild docs/
```

`dist/` is committed so `npx github:...` needs no build step. Run `npm run build` before committing.

## Limitations

- **Live2D rendering has not been tested yet** (see above). It uses pixi-live2d-display's Cubism 4 framework, so
  Cubism 5-only features may not render even once Core is installed.
- The emotion lexicon is small and literal. Sarcasm, context and character voice are the caller's job: pass `emotion`.
- Vowels from audio come from a crude band-energy heuristic. They make the mouth look varied; they are not phoneme-accurate.
- Bounds come from the idle pose. Rigs that include a background (memorial-lobby scenes) need `hideSlots` or `frame`.
- One character per clip. No Spine 3.7 or older. Each call starts a fresh headless Chrome (about 1–2 s).
- Render time is a few seconds per second of 1080x1920 video. ProRes 4444 files are large (about 20 MB/s).
- The output formats are the standard alpha formats, but importing them has not been tested inside specific editors
  (Remotion, CapCut, Premiere, Resolve).

## License

MIT for rigcast's code, the Kyu rig and the images in `docs/`. Runtimes you install or fetch keep their own terms. In short:
**Spine runtimes** require each user to hold a Spine Editor license.
**Live2D Cubism Core** is proprietary and is only downloaded after you accept its license.
The demo **voice** is Raon-Speech-9B output (CC-BY-NC-4.0).
Details: [THIRD_PARTY.md](THIRD_PARTY.md).

---

## 한국어

**rigcast**는 Spine(.skel/.json + .atlas) 또는 Live2D(.model3.json) 캐릭터와 대본을 받아, 배경이 투명한 9:16
"숏츠 진행자" 클립을 코드만으로 만드는 MCP 서버입니다. 대사마다 감정을 붙이고(한/일/영 규칙 기반, 호출 측 지정이
우선), 표정·모션을 바꾸고, TTS나 녹음 음성으로 립싱크해서 WebM(VP9 알파), ProRes 4444, PNG 시퀀스, 미리보기 MP4로
내보냅니다. 렌더는 헤드리스 Chrome + PixiJS에서 프레임 단위로 시계를 진행하므로 몇 번을 돌려도 같은 결과가 나옵니다.

- 설치: `claude mcp add rigcast -- npx -y github:4kwang17/rigcast-mcp` (Node 20+, ffmpeg, Chrome 필요)
- 모델이 없으면 `make_sample_rig`로 샘플 마스코트 "큐"를 만들어 바로 써 볼 수 있습니다.
- Spine 3.8 / 4.0 / 4.1 / 4.2 / 4.3은 실제 렌더로 확인했습니다. **Live2D는 구현했지만 아직 렌더 검증 전입니다.**
  Cubism Core는 독점 라이선스라 사용자가 약관에 동의한 뒤
  `npx -y github:4kwang17/rigcast-mcp fetch live2d-core --accept-live2d-license`로 직접 받아야 합니다.
- 라이선스 주의: Spine 런타임은 사용자마다 Spine 에디터 라이선스가 필요합니다. 데모 음성은 Raon-Speech-9B(CC-BY-NC-4.0)로 만들었습니다.
  블루 아카이브 등 게임 리소스는 저장소에 넣지 않으며, 본인이 쓸 권리가 있는 파일로만 사용하세요.

## 日本語

**rigcast** は Spine(.skel/.json + .atlas)または Live2D(.model3.json)のキャラクターと台本から、背景が透明な 9:16 の
「ショート動画のホスト」クリップをコードだけで書き出す MCP サーバーです。台詞ごとに感情を判定し(日・韓・英のルール
ベース。呼び出し側の指定が優先)、表情とモーションを切り替え、TTS や録音音声でリップシンクして、WebM(VP9 アルファ)、
ProRes 4444、PNG 連番、プレビュー MP4 を出力します。ヘッドレス Chrome + PixiJS でフレームごとに時計を進めるため、
何度レンダリングしても同じ結果になります。

- 導入: `claude mcp add rigcast -- npx -y github:4kwang17/rigcast-mcp`(Node 20+、ffmpeg、Chrome が必要)
- モデルがなくても `make_sample_rig` でサンプルのマスコット「キュー」を作って試せます。
- Spine 3.8 / 4.0 / 4.1 / 4.2 / 4.3 は実際のレンダリングで確認済みです。**Live2D は実装済みですが、まだレンダリング未検証です。**
  Cubism Core はプロプライエタリなので、利用者が規約に同意したうえで
  `npx -y github:4kwang17/rigcast-mcp fetch live2d-core --accept-live2d-license` で取得してください。
- ライセンス: Spine ランタイムは利用者ごとに Spine Editor ライセンスが必要です。デモ音声は Raon-Speech-9B(CC-BY-NC-4.0)。
  ゲームのリソースはリポジトリに含めていません。権利のあるファイルでご利用ください。

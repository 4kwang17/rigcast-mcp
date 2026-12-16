# Duet: two hosts, one call (`render_dialogue`)

![Kyu and Tally banter: one render_dialogue call](../hero.gif)

One `render_dialogue` call made the characters in this clip (the README hero). The full clip with sound is
[hero.mp4](../hero.mp4) (540x960, 20.6 s); the transparent WebM came out of the same call, and
[hero-alpha.png](../hero-alpha.png) is one decoded frame of it over a checkerboard. Kyu (left) and Tally (right) are
rigcast's MIT sample characters. The voices are Raon-Speech-9B (see [Credits](#credits)).
[`scripts/make-duet-demo.mjs`](../../scripts/make-duet-demo.mjs) makes the call over stdio with the official SDK
client, then dresses the call's preview MP4: captions from the SRT sidecar the call wrote (with an English gloss), and
the two-lane strip at the top drawn from the timeline JSON it wrote (each host's lines, the listener's nods as ticks,
mirrored emotions as dots, and a playhead). The GIF above is cropped to the captions and the hosts; the strip is in
hero.mp4.

The call (file paths shortened):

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
  "layout": "duo-shorts",
  "background": "bg.png"
}
```

It returned 619 frames (20.633 s) with the lines tagged happy, surprised, neutral, surprised and 15 generated
reactions (3 contagion, 5 nods at punctuation, 5 nods at audio pauses, 1 release, 1 attentive). Two runs of this
call on 2026-12-17 gave identical decoded-frame md5 lists (619 of 619 frames unique) and identical SRT files;
render_seconds 39.6 at load 4.6. The measurements below were taken on `demo14`, the same call without the fourth
line (14.1 s), before the hero was extended.

No emotion, reaction or blink was set by hand. In the clip:

- Tally mirrors Kyu's happy greeting 0.3 s into it and nods at Kyu's pause after "안녕!".
- Kyu mirrors Tally's surprise and nods at her question marks, with its lip-sync mouth shut.
- On Kyu's neutral explanation, Tally turns to attentive neutral and nods at its pauses.

`bg.png` is a generated backdrop (an ffmpeg gradient with boxes, no third-party art).

## What it does

`render_dialogue` takes a cast of exactly two hosts and one script whose lines each name a `speaker`. It returns one
transparent clip of the whole canvas.

1. **Timing.** The script is timed once, as in `render_clip` (audio length, or an estimate from the text). At every
   change of speaker, the new line waits until the previous speaker's mouth track has ended.
2. **Speaking and listening.** Each host gets its own script: its own lines at their absolute times, plus silent
   "listener" lines that carry the reactions below and its blinks. The speaker's mouth moves (lip sync from its
   audio, or from the text). The listener's lip-sync mouth stays at 0.
3. **Rendering.** Each host is rendered by the unchanged `render_clip` code into a PNG tile the size of its slot, one
   host after the other. One ffmpeg pass then lays both tiles on a transparent canvas and writes every output.
4. **Outputs.** `webm` (VP9 alpha), `mov` (ProRes 4444), `png` (RGBA sequence) and `preview` (H.264 over
   `background`). The call also writes one mixed WAV, a speaker-labelled SRT (`1`, `00:00:00,400 --> 00:00:04,870`,
   `큐: 안녕! …`) and a timeline JSON. The timeline lists every line, every generated reaction with its rule, and
   every blink.

| Argument | Meaning |
|---|---|
| `cast` | Exactly 2 hosts: `{id, name?, model, mapping?, seed?, side?}`. `model` is `builtin:kyu`, `builtin:tally`, or any model path `render_clip` accepts. |
| `script.lines[]` | `{speaker, text, audio?, emotion?, intensity?, motion?, start?, duration?, reaction?}`. |
| `reaction` | Per-line override of the listener: `{emotion?, intensity?, motion?}` (motion `null` = no nods), or `false` for none. |
| `layout` | `duo-shorts` (1080x1920, both hosts along the bottom 40%) or `duo-wide` (1920x1080, one in each bottom corner). `width`/`height` scale it. |
| `reactions` | `false` turns the listener rules off (the listener only idles and blinks). |
| `formats`, `background`, `out_dir`, `name`, `fps`, `keep_layers` | As in `render_clip`. `keep_layers` keeps the per-host PNG tiles, which are deleted otherwise. |

The two built-in hosts are drawn on first use (about 2.3 s each) into the rigcast cache, so a dialogue needs no model
files. With no `background`, the preview uses a dark slate.

## The listener rules

These are fixed, deterministic heuristics. They are not a model of how people listen, and nobody has rated them
with viewers. The constants live in `REACTION_RULES` (src/reactions.ts).

| Rule | What happens |
|---|---|
| contagion | A partner line tagged surprised, angry, sad or happy at intensity 0.6 or more is mirrored at 0.6, 0.3 s after the line starts. |
| attentive | Any other partner line: the listener goes to neutral at the same moment. |
| aizuchi (nod) | A nod at each sentence end (`. ! ? …` and full-width forms, placed by syllable position) and at each audio pause of 350 ms or more. Nods are at least 1.2 s apart. A sentence end within 0.6 s of a real pause moves onto the pause. |
| release | A mirrored emotion goes back to neutral 0.5 s after the partner line ends, unless the host's own line or its next reaction decides its face within 1.0 s. |
| settle | After its own line, a host that hears nothing for more than 2.5 s goes neutral 1.2 s after the line, as `render_clip` does. |
| blinks | Each host keeps its own seeded blink rhythm (the seed defaults to a hash of the id). When two onsets fall within 6 frames, the host that is listening moves its blink. |
| override / off | `reaction` on a line replaces the emotion and/or the nods; `false` keeps the listener neutral and still. |

A reaction that would fall inside the listener's own line is dropped, because its own line decides its face there.
A nod needs a `nod` motion in the mapping or the model (both built-in hosts have one). Without it, the listener does
not nod and the call returns a warning.

## The claim and how it was tested

**Claim (falsifiable):** one `render_dialogue` call produces a deterministic two-host alpha clip in which:

- during every partner line, the listener's lip-sync mouth is at 0.05 or less on 100% of frames;
- every strong partner emotion is mirrored 0.3 s ± 1 frame after the line starts;
- the listener is never left in a stale emotion more than 1.0 s past a partner line;
- the hosts' blink onsets are always at least 6 frames apart.

**Baseline:** the public version (31ae029), where a two-host clip means two `render_clip` calls plus a manual
overlay.

**Where the numbers come from:**

- Plan-level numbers come from the per-host timelines exactly as `render_clip` builds them (`buildTimeline`).
- Render-level numbers come from real renders on one Linux machine on 2026-12-17: Chrome drew through ANGLE on the
  Intel iGPU (Mesa, OpenGL ES 3.2), with ffmpeg 8.
- Three scripts were used:
  - `voiced30`: 6 Korean lines with Raon voices, 30.0 s.
  - `text30`: 10 Korean lines without audio, 33.5 s.
  - `demo14`: the call above, 14.1 s at 1080x1920.

| Check | Baseline (31ae029) | `render_dialogue` |
|---|---|---|
| Listener lip-sync open ≤ 0.05 during partner lines | (no partner lines in a single clip) | 826/826 frames (voiced30), 882/882 (text30), 374/374 (demo14); max 0 |
| Speaker's voiced frames with open > 0.15 | n/a | 605/605 (voiced30), 281/281 (demo14). Text-only lines: 697/882 frames (dips between syllables) |
| Strong partner emotion mirrored at start + 0.3 s ± 1 frame | none (0 of 4 / 0 of 6) | 4/4 (voiced30), 6/6 (text30), 2/2 (demo14), each on the target frame and present in the rendered cue track |
| Listener keeps its own earlier emotion during partner lines ("freeze"), share of frames from start + 0.3 s | Kyu 67.6% / Tally 7.1% (voiced30); 37.5% / 13.4% (text30); 31.5% / 57.2% (demo14) | 0% in all three |
| Stale emotion past a partner line's end | max 0.6 s (the listener usually talks next) | max 0.5 s; 0 cases over 1.0 s |
| Listener nods | 0 | voiced30: 15 nods; all 19 sentence ends and silencedetect pauses (-45 dB, 0.35 s) got a nod, 16 within ±1 frame and 3 snapped onto the real pause 0.07-0.37 s later; nearest two nods 1.27 s apart. text30: 18 nods for 21/21 sentence ends, nearest 1.41 s apart |
| Blink onsets, 30 s, default ids | 9 of 9 onsets identical (both seed 7: frames 25, 91, 210, …); 45 shared blink frames | 0 shared frames, nearest onsets 8 frames apart. Forcing both seeds to 7: 9 onsets moved, nearest 6 frames apart, 0 shared frames |
| Host slots intersect | 0 px with `wipe-left` + `wipe-right`; full overlap if both clips use the same preset | 0 px for duo-shorts (506x768 tiles at x 22 and 552) and duo-wide (576x776 at x 58 and 1286), both inside the canvas |
| Composite alpha = max(alpha_A, alpha_B) of the placed tiles, ±1/255 (PNG output) | n/a | 100% of 2,073,600 pixels on frames 84, 211, 338 |
| WebM alpha mean abs. error vs its own PNG output | single-host `render_clip` WebM: 0.031, 0.031, 0.027 /255 | 0.034, 0.039, 0.033 /255 (target: within +0.5/255) |
| ffprobe of the WebM | | vp9, alpha_mode=1, 1080x1920, 422 frames = round(14.067 × 30), one Opus stream ending 0.22 frames after the video |
| Determinism (two identical calls) | | identical decoded-frame md5 lists (422 frames, 422 unique), PNG frames, SRT and timeline JSON. A third render after the last code change matched too |
| SRT | none | one cue per line, speaker-labelled, times equal to the timeline's to the millisecond |

The freeze row is the real difference from the baseline. In the two-clip baseline, a host that just finished a
happy line stays happy through its partner's surprised line. The stale-after-end metric hides this, because the
frozen host usually speaks again right after.

A bug found and fixed during this check: a partner line shorter than the 0.3 s latency (say a 0.2 s "헐!") got its
mirrored emotion after the line had ended. The release rule then read the face at the line's end, found it still
neutral, and never released it. In the reproduction the listener stayed surprised for 9.25 s, until its own next
line. After the fix it lets go 0.5 s after the line. The regression test is
`short_partner_line_mirror_never_released`.

## Memory and cost

The machine hit the OOM killer on 2026-12-17, so the partial version's `Promise.all` was measured against rendering
the hosts one after the other. The test was the 14 s `demo14` script at 1080x1920 with default outputs (WebM +
preview). Memory is the whole process tree (Node, Chrome, ffmpeg), sampled every 0.5 s. PSS splits shared pages
between processes; summed RSS counts Chrome's shared memory once per process.

| Route | Wall time (s) | Peak tree PSS (MiB) | Peak summed RSS (MiB) | Host-render phase peak PSS |
|---|---|---|---|---|
| hosts one after the other (default) | 25.1, 25.9, 25.8 | 1580, 1584, 1602 | 1666, 1654, 1696 | 981 MiB (3.9 s) |
| both hosts at once (`Promise.all`, removed) | 25.5, 25.2, 25.6 | 1548, 1587, 1601 | 3159, 3200, 3193 | 1486 MiB (3.1 s) |
| single-host `render_clip`, same canvas, duration and lines | 22.5, 22.3, 22.6 | 2348, 2378, 2339 | 3125, 3151, 3113 | |
| `render_dialogue`, cost runs alternated with the line above | 25.3, 25.6, 26.6 | 1533, n/a, 1543 | 1656, n/a, 1641 | |

- Rendering both hosts at once was not faster: the two host tiles take about 4 s, and the ~21 s composite encode
  dominates. It did raise the render-phase peak by half, so it was removed rather than kept behind an option.
- The whole call peaks in the composite ffmpeg (VP9 alpha + H.264 at 1080x1920).
- Measured this way, a duet costs 1.15x a single-host `render_clip` of the same size and length (mean 25.83 s vs
  22.46 s). Its peak tree PSS is about 0.8 GB lower, because Chrome and the large encoder never run at the same
  time.
- On the middle cost run the memory sampler crashed (a race reading `/proc`), so only its wall time is listed.
- Load averages ranged from 0.8 to 8.7 during these runs: another job shared the machine. Single-host and duet runs
  were alternated so that both saw similar load.

The core did not change. With the same tools before and after:

- The README hero render gives the same 548 decoded-frame md5s as at 31ae029 (25.3 s before, 25.2 s after; peak
  PSS 2408 vs 2437 MiB).
- `rigcast-mcp sample-rig` still writes the five Kyu files sha256-identical to `examples/kyu/`. Tally is a palette
  variant: same rig, other colours, its own file names.

## Prior art

Two-host dialogue video is not new, and the listener heuristics follow decades-old research. The combination this
feature offers:

- it is an MCP tool, so the client's model writes the script and can override any reaction;
- it works with the rigs rigcast already reads;
- frames are deterministic;
- the output has alpha for compositing;
- it runs wherever Node, Chrome and ffmpeg run. Only Linux was tested.

| Project | What it does | Difference from this |
|---|---|---|
| [dikmri/zundamon-video](https://github.com/dikmri/zundamon-video) (1 star) | A Claude Code skill: ask for an explainer and get a ずんだもん × 四国めたん 掛け合い video. Mora lip sync, blinks, 12-13 expressions, arm poses. Playwright + ffmpeg to a 1920x1080 mp4. | Windows 10/11 and VOICEVOX, fixed 立ち絵, opaque mp4 with HTML boards; no listener rules described |
| [sougetuOte/Laterna](https://github.com/sougetuOte/Laterna) (0 stars) | 掛け合い lesson videos plus a review PDF from one request. VOICEVOX + Remotion + own 立ち絵 | Course-material pipeline, not a render tool |
| [livliv-dev/stage](https://github.com/livliv-dev/stage) (97 stars, Apache-2.0) | Up to 30 AI characters talk to each other and look at whoever they talk to; records 16:9 / 9:16 MP4, or characters alone via OBS | LLM-driven live conversation, recorded in real time; not a scripted, deterministic render |
| [oov/aviutl_psdtoolkit](https://github.com/oov/aviutl_psdtoolkit) (124 stars) | AviUtl plugin: PSD 立ち絵 with lip sync | Manual timeline editing in AviUtl (Windows) |
| [YMM4](https://manjubox.net/ymm4/) | Windows GUI for ゆっくり-style 掛け合い videos | GUI editor, not callable by an agent |

Star counts are from the GitHub API on 2026-12-17. The descriptions come from each project's README.

## Research the rules borrow from

These works are inspiration only. The rules above are much simpler: punctuation and pause timing instead of
prosody, and fixed delays.

- R. M. Maatman, J. Gratch, S. Marsella. *Natural Behavior of a Listening Agent.* IVA 2005, LNCS 3661.
- J. Gratch, A. Okhmatovskaia, F. Lamothe, S. Marsella, M. Morales, R. J. van der Werf, L.-P. Morency.
  *Virtual Rapport.* IVA 2006, LNCS 4133.
- N. Ward, W. Tsukahara. *Prosodic features which cue back-channel responses in English and Japanese.* Journal of
  Pragmatics 32(8), 2000.

## Limitations

- **Exactly two hosts.** They face the camera; there is no gaze toward the speaker. The busts sit in fixed slots
  (two layouts).
- **Rigs tested.** Only the two built-in Spine hosts have been rendered: at 1080x1920, 540x960, 360x480 and, for
  duo-wide, 960x540. No third-party rig has been tried in a dialogue.
- **Live2D.** Live2D hosts would get the reactions, but their blinks come from the Cubism framework and are not kept
  apart. Live2D itself has never been render-tested in rigcast.
- **Mouth claim.** "Mouth shut" means the lip-sync track. An expression's own mouth shape still shows: the surprised
  face has a small open "o".
- **Rules.** The rules cover KR/JP/EN punctuation and audio pauses only, with no prosody. With `reactions: false`
  the listener keeps `render_clip`'s own behaviour, including the freeze.
- **Determinism.** It was measured on one machine. Identical frames across GPUs or drivers are not tested.
- **Run time.** A 14 s 1080x1920 dialogue took about 26 s here. A 30 s one can exceed the 60 s request timeout of
  some MCP clients unless the server runs it as a background job. The tool sends progress notifications when the
  client asks for them.
- **Spine licence.** Kyu and Tally are MIT, but they render through the Spine runtime. Under the Spine Runtimes
  License each user needs their own Spine Editor licence; see THIRD_PARTY.md.

## Credits

The demo voices are KRAFTON/Raon-Speech-9B, default voice (no reference audio), licensed CC-BY-NC-4.0, so the demo
audio is for non-commercial use. Tally's lines are the same voice raised about 3 semitones with ffmpeg (median
F0 ratio 1.17-1.20, same length). whisper-small transcribes all four hero takes as the script (checked 2026-12-17), except
"탤리" heard as "텔리" and "응" as "음", which sound the same; whisper large-v3-turbo gave the same result on the
earlier demo takes. The voice files are not in the
repository; only the demo MP4 carries them. Captions were rasterised with libass using the system Noto Sans CJK and
DejaVu Sans Mono fonts (no font files are included).

## 한국어

`render_dialogue` 한 번의 호출로 두 진행자의 만담을 투명 배경 클립 하나로 렌더링합니다. 말하는 쪽은 립싱크하고, 듣는
쪽은 고정된 규칙에 따라 반응합니다.

- 상대의 강한 감정을 0.3초 뒤에 따라 합니다.
- 문장 끝과 쉼에서 1.2초 이상 간격으로 끄덕입니다.
- 상대의 줄이 끝나고 1초 안에 무표정으로 돌아갑니다.

두 진행자의 깜박임은 6프레임 이상 떨어뜨리고, 화자 이름이 붙은 SRT도 함께 만듭니다. 두 진행자는 차례로
렌더링하므로, 같은 크기의 `render_clip` 한 번보다 피크 메모리가 낮습니다. 측정에서는 시간이 1.15배 걸렸습니다.
규칙은 휴리스틱이며, 실제 사람처럼 듣는다고 주장하지 않습니다.

## 日本語

`render_dialogue` を一度呼ぶだけで、二人の掛け合いを透過クリップ一本に書き出します。話し手は口パクし、聞き手は
固定のルールで反応します。

- 相手の強い感情を 0.3 秒後に真似ます。
- 文末や間で 1.2 秒以上あけてうなずきます。
- 相手のセリフが終わって 1 秒以内に無表情へ戻ります。

二人のまばたきは 6 フレーム以上ずらし、話者名付きの SRT も出力します。二人は一人ずつ描画するので、ピークメモリは
同じサイズの `render_clip` 一回より低く、時間は計測で 1.15 倍でした。ルールはヒューリスティックで、人間らしさは
主張しません。

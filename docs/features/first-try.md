# First try works

This branch fixes the ways a fresh install of rigcast broke or hung before it rendered anything. It makes no claim to novelty; it is about reliability. Every path in the README now either returns its output from a cold MCP client or fails within seconds with an error that says what to do.

What changes for you:

- **No ffmpeg:** you get an error with install commands (brew / winget / apt) in milliseconds. Before, the call hung.
- **`~` in paths:** `~/kyu` means your home folder, whichever folder the MCP host started the server in.
- **Backgrounds:** a video or GIF background loops behind the preview, without its sound. (`render_still` uses its first frame; this was checked once with an MP4.) A background file that does not exist is an error that names the absolute path, not a silent slate colour.
- **Long renders:** a render longer than the client's request timeout keeps running. `render_clip` answers `{status: "running", job_id, ...}` and `render_status` returns the result.
- **Vowel shapes:** with voice audio, the line's text now guides which mouth vowel each frame gets. See [Vowel shapes](#vowel-shapes-from-voice-audio) for exactly what that means, including the case where the text is wrong.
- **`list_presets`:** it now describes the output formats only by what was measured. It no longer names video editors that were never tested, and it marks Live2D as experimental.

All numbers below compare the published version (commit `31ae029`, "base") with this branch ("after"). Each comes from `scripts/bench-first-try.mjs`, run on 2026-12-17 on the same machine in the same session (Linux, 20 cores, Chrome with ANGLE on Intel Mesa GL). The load average from `uptime` is given next to each timing. The scratch folders used were `$W` = a work folder, `$BASE` = `git archive 31ae029` unpacked with this checkout's `node_modules`, and `$V` = a folder holding the four README voice lines (`line1.wav`..`line4.wav`, Raon-Speech-9B default voice). The scenario, retry and 8-line rows were re-run on the final code of this branch. The 12-line, hero and vowel rows come from the same code before the job queue and some wording changes were added. A lone job takes its queue slot at once, and the hero and vowel runs call `renderClip` and `mouthFromPcm` directly, so those changes do not affect them.

## Results

| Case | Base (31ae029) | After | Command |
|---|---|---|---|
| ffmpeg missing (`RIGCAST_FFMPEG` points to a missing file) | no answer: the client gave up at 125.1 s | `isError` after 0.007 s, with brew / winget / apt commands | `BENCH_HANG_S=125 BENCH_ONLY=missing_ffmpeg node scripts/bench-first-try.mjs scenarios $BASE $W/hang`; `scenarios . $W/s` |
| ffmpeg dies mid-stream (stub exits 1 after 200 kB of frames) | no answer: the client gave up at 30.0 s | `isError` after 0.47 s (0.54 s in an earlier run): `ffmpeg exited 1: stub: simulated crash` | `scenarios` (same runs) |
| `make_sample_rig {out_dir: "~/kyu"}`, server started in `/` | `EACCES: permission denied, mkdir '/~/kyu'` | written to `$HOME/kyu/kyu.json` (2.5 s) | `scenarios` |
| same call, server started in a project folder | wrote `<project>/~/kyu2/` (a folder literally named `~`) | written to `$HOME/kyu2/` | `scenarios` |
| MP4 background (0.6 s, with an audio track) | `ffmpeg exited 8: Option loop not found` | preview has 39 of 39 frames (looped) and 0 audio streams | `scenarios` |
| GIF background | `ffmpeg exited 8: Option loop not found` | 39 of 39 frames | `scenarios` |
| background file missing | rendered over the slate colour, no warning (corner pixel `#1b1f2e`) | `isError` after 0.001 s: `background not found: /abs/path/missing.png. Colours are ...` | `scenarios` |
| 8 voiced lines, 36.0 s clip, 1080x1920 webm, SDK client with its default 60 s timeout | finished at 59.7 s, 0.3 s under the limit (load 1.95) | `running` at 45.0 s (progress 0.843, eta 9 s), then the result from `render_status` at 53.0 s; 27 progress notifications, at most 2.0 s apart (load 1.61). An earlier run at load 3.53: `running` at 45.0 s, result at 61.1 s | `node scripts/bench-first-try.mjs long <checkout> $W/long $V` |
| 12 voiced lines, 53.8 s clip, same client | `-32001 Request timed out` at 60.0 s; the result never reached the client (load 4.01) | `running` at 45 s and 90 s, then the result at 90.6 s; 47 progress notifications, at most 2.0 s apart (load 5.63) | `BENCH_LINES=12 node scripts/bench-first-try.mjs long ...` |
| client timeout of 5 s, then the identical call again | both calls `-32001`; 2 Chrome processes started for the same arguments (same output path) and no result arrived | 1st call `-32001` at 5 s; the 2nd call attached to the same job (`running` at 8.7 s); result at 9.0 s (10.8 s in an earlier run); 1 Chrome process, 1 job | `node scripts/bench-first-try.mjs retry <checkout> $W/retry` |
| two different renders started at once (`wait_s: 0`) | (no jobs: each call blocked its request) | 2nd job reported `queued`; both finished (120 frames each, 4.8 s and 9.7 s after their calls); at most 1 Chrome process at a time | `node scripts/bench-first-try.mjs queue . $W/queue` |
| steady synthetic /a/ with the text `ああああ` | `a` on 50% of voiced frames | `a` on 100% | `node scripts/bench-first-try.mjs vowels <checkout>` |
| synthetic あいうえお, per-frame vowel accuracy (5 voice conditions) | 0.267 to 0.483 | 0.917 in all 5 | `vowels` |

Notes on the table:

- **The 8-line case:** the plan expected the base to fail it. An earlier scout run measured `-32001` at 60.0 s on a 62.0 s render, at a higher load. Today, at load 1.95, the base finished 0.3 s inside the limit. So the 8-line clip sits right at the limit and its outcome depends on machine load. The 12-line row shows the failure reproducibly.
- **The steady /a/ baseline:** the critic's synthesiser gave 40% `a` (with `i` .30 and `o` .30). This bench's synthesiser gives 50% (`i` .063, `e` .437). Both are far from the 90% gate.

## The core is unchanged

The README hero is `render_clip` with the arguments of `scripts/make-demo.mjs` step 2 and the four Raon lines. It was run back to back on both checkouts with `node scripts/bench-first-try.mjs hero <checkout> $W/hero $V`:

| | Base | After |
|---|---|---|
| render_seconds | 28.7 (load 1.23 before, 3.37 after) | 28.9 (load 3.32 before, 4.22 after), +0.7% |
| frames, duration | 548, 18.267 s | 548, 18.267 s |
| emotions | happy, surprised, sad, happy | happy, surprised, sad, happy |
| placement, line timings, result keys, warnings | identical | identical |
| decoded-frame md5 list | identical to the two archived baseline runs (`cmp` of `md5.txt`) | differs on 517 of 548 frames (see below) |

The archived baseline runs took 49.1 s and 40.7 s, but their load was not recorded. The comparison above is the same-session one.

Only the mouth vowel labels change. The rendered frames (lossless PNG, `hero <checkout> $W/png $V png`) differ on 263 of 548 frames, all inside Kyu's mouth:

- **Where the pixels differ:** the union bounding box of every differing pixel is x 777..832, y 1585..1649, which is 56 x 65 px.
- **The mouth's own area:** the mouth slot's footprint, meaning the pixels that change when the slot is hidden (`hero ... nomouth`), is x 777..832, y 1573..1649. The character itself covers x 536..1079, y 1067..1919.
- **Which frames differ:** all 263 differing frames are among the 279 frames whose vowel label changed between the two versions. In the other 16, the mouth is open only 0.15-0.29, below the 0.3 at which `page/stage.js` switches to vowel attachments, so Kyu shows `mouth_half` whatever the vowel. The mouth-open curve is identical.
- **Where the PNG frames came from:** the base and no-mouth PNG sequences were rendered from the base checkout earlier the same day and archived. In this session, the base checkout reproduced its archived WebM md5 list exactly, so they were not rendered again.

Commands:

```
node scripts/bench-first-try.mjs hero $BASE $W/hero-base $V            # WebM + preview, md5 list
node scripts/bench-first-try.mjs hero .     $W/hero-after $V
node scripts/bench-first-try.mjs hero $BASE $W/png-base $V png         # lossless PNG frames
node scripts/bench-first-try.mjs hero .     $W/png-after $V png
node scripts/bench-first-try.mjs hero $BASE $W/png-nomouth $V nomouth  # mouth slot hidden
node scripts/bench-first-try.mjs framediff $W/png-base/demo_frames $W/png-after/demo_frames $W/png-nomouth/demo_frames
node scripts/bench-first-try.mjs raon . $BASE $V                       # which frames change vowel label
```

The WebM output is lossy VP9, so the decoded WebM frames differ more widely: 517 frames, with a bounding box of x 534..1079, y 1062..1919, i.e. the whole character. Outside the mouth box, the mean channel difference between the base and after WebMs is 1.65 / 255 (max 115). That is smaller than the WebM's own encoding error against the lossless frames, which is 1.82 / 255 (max 255) over the same area:

```
node scripts/bench-first-try.mjs framediff $W/hero-base/demo.webm $W/hero-after/demo.webm 777,1573,832,1649
node scripts/bench-first-try.mjs framediff $W/png-base/demo_frames $W/hero-base/demo.webm 777,1573,832,1649
```

So "md5 differences only inside the mouth rect" holds for the rendered frames (PNG), not for the VP9 file.

## Vowel shapes from voice audio

**Before:** each voiced frame was ranked against the clip's own spectral-band ratios and cut at fixed percentiles (0.6 / 0.4). That puts a ceiling on every vowel's share of the frames, so a held /a/ could never read as /a/ for most of its length.

**Now, when a line has text:**

1. The text's vowel shares (the same syllable rules as the text-only lip sync) set a capacity per vowel: that vowel's share of the voiced frames, plus 5% of them.
2. LPC formants (F1, F2 from a 30 ms window, by Levinson-Durbin and polynomial roots) choose the frames. Each frame goes to its nearest vowel target that still has capacity, cheapest pairs first.
3. The targets are shifted, by at most 25%, toward this voice's median formants.

**Without text,** labelling is unchanged.

**What this means:**

- **The line text sets the vowel counts.** If the text is wrong, the vowels are wrong. A steady synthetic /a/ labelled with the text `いいいい` comes out `i` 75%, `o` 12.5%, `a` 6.3%, `e` 6.3%.
- **The text's order is not used, only its shares.** Audio in the order おえういあ, labelled with the text `あいうえお`, still scores 0.933. あいうえお audio with the over-weighted text `ああいうえお` scores 0.90.
- **The counts are caps, not targets.** A vowel can end up below its text share when few frames sound like it.

**On the four real Raon lines** (Korean, 72-157 voiced frames each), 58-64% of the voiced frames were relabelled. Here is the L1 distance between each line's label shares and its text's vowel shares:

| Line | Base | After |
|---|---|---|
| 1 | 0.47 | 0.26 |
| 2 | 0.23 | 0.30 |
| 3 | 0.49 | 0.30 |
| 4 | 0.59 | 0.23 |

This is a distribution shift only. There is no phoneme ground truth for these lines, so no accuracy is claimed for real speech. Labelling the four lines took 87 ms in total.

## Paths

MCP hosts start servers wherever they like. Claude Code uses the project folder; other hosts may use `/`, which is not writable. No shell runs in between, so `~` arrives literally. The rules, in `src/paths.ts`:

- **Home folder:** `~` and `~/...` always mean the home folder, in every path argument: `model`, `atlas`, `mapping`, `save_mapping`, `out_dir`, `background`, `script.audio`, `script.srt` and `lines[].audio`. The same goes for `RIGCAST_OUT_DIR`.
- **Relative paths** resolve against the server's working directory, as before. So a Claude Code launch sees no change; the `tilde_path_written_to_cwd` test checks this.
- **Unusable working directory:** only when that directory is a filesystem root or not writable do relative outputs go under `RIGCAST_OUT_DIR` (default `~/rigcast-renders`). Relative inputs are then looked up in both places.
- **Missing inputs:** a missing input fails with every absolute path that was tried.
- **The CLI** (`rigcast-mcp render job.json`) expands `~` but never redirects.

## Render jobs

**The 60 s limit.** The MCP TypeScript SDK gives up on a request after 60 s by default (`DEFAULT_REQUEST_TIMEOUT_MSEC = 60000` in `@modelcontextprotocol/sdk` 1.32), and progress notifications reset that timer only when the client opts in. Issue [anthropics/claude-code#63379](https://github.com/anthropics/claude-code/issues/63379) reports the desktop app cancelling stdio tool calls at about 60 s; that report was not reproduced here.

**Claude Code and stdio servers.** The [Claude Code environment variable reference](https://code.claude.com/docs/en/env-vars) (read 2026-12-17) states the following:

- `MCP_TIMEOUT` is the timeout for MCP server *startup* (default 30000 ms).
- `MCP_TOOL_TIMEOUT` defaults to 100000000 ms, and "Stdio and WebSocket servers have no per-request timer".
- `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT` aborts a call after a silence with no response and no progress notification. Its stdio default is 30 minutes.

**How render jobs work:**

- `render_clip` waits up to `wait_s` seconds (default 45, at most 600). Before then it answers with the finished result, exactly as before; `test/e2e.test.mjs` checks the keys. After that it answers `{status: "running", job_id, stage, progress, done, total, elapsed_s, eta_s, planned_outputs, next}`.
- `render_status {job_id, wait_s}` waits again and returns the same result `render_clip` would have.
- While waiting, the server sends `notifications/progress` about every 2 s if the request carries a `progressToken`.
- **Identical calls attach.** The key is the call's arguments plus the size and mtime of every input file and of the model's asset files. Render outputs are left out of the key, so rendering into the model's own folder does not change it. A retry after a client timeout therefore gets the running job, not a second render. A finished job is reused while its output files still exist.
- **A cancelled request** (client timeout, user abort) stops the waiting, never the job. When the cancel says the client timed out, later waits stay under 75% of that time. In the retry run above, the server learned a 5 s timeout and answered within 3.7 s.
- **One job runs at a time** (`RIGCAST_MAX_JOBS` raises this). Later jobs report stage `queued`. Before jobs existed, every render blocked its call, so peak memory was one Chrome plus one ffmpeg; the queue keeps it there.
- **Jobs live in the server's memory.** A finished job is kept for 30 minutes (`RIGCAST_JOB_KEEP_MIN`), and every job is lost when the server restarts. There is no tool to cancel a running job; restarting the server stops it.

For integrators, from `src/jobs.ts`:

```ts
startJob<T>(kind: string, args: unknown, run: (onProgress: OnProgress) => Promise<T>,
            opts?: { reusable?: (result: T) => boolean }): { job: Job<T>; attached: boolean }
waitInRequest(job: Job, waitS: number, extra?: RequestContext): Promise<boolean> // true = finished
awaitJob(job: Job, waitMs: number, signal?: AbortSignal): Promise<boolean>
runningStatus(job: Job): RunningStatus
inputStamps(files: (string | undefined | null)[], model: string): [path, size, mtimeMs][]
jobAnswer(job: Job, waitS: number, extra?: RequestContext): Promise<CallToolResult-shaped object>
type OnProgress = (p: { stage: string; done: number; total: number; outputs?: Record<string, string> }) => void
```

`renderClip(o, { onProgress })` reports `loading`, `rendering` and `encoding`, with `done` counted in frames that ffmpeg has encoded. Calling `renderClip(o)` without hooks works as before. A tool such as `render_dialogue` can be wrapped the same way `render_clip` is in `src/server.ts`, and `render_status` already serves jobs of any kind:

```ts
const { job } = startJob('render_dialogue', { ...opts, stamps }, (p) => renderDialogue(opts, { onProgress: p }), { reusable });
return jobAnswer(job, a.wait_s ?? 45, extra);
```

## ffmpeg

- **Before Chrome starts:** `render_clip`, `render_still`, `make_sample_rig`, and `inspect_model` with a thumbnail run `ffmpeg -version` once per process. `analyze_script` does too, when a line has audio. Only success is cached, so installing ffmpeg needs no restart.
- **When ffmpeg dies:** if ffmpeg fails while frames are streaming (it exits, or the pipe breaks), every pending and later frame write is rejected at once. Before, a write waited for a `drain` event that never came. On a failed render, ffmpeg is killed, so a looping background cannot keep it running.
- **No ffprobe at run time:** rigcast never needed ffprobe to render, and it still does not. Backgrounds are identified from `ffmpeg -i`'s stream listing; the `ffprobe_required_for_backgrounds` test checks this. Only the test suite uses ffprobe.

## Pre-warm the npx cache

`MCP_TIMEOUT` in Claude Code covers server *startup*. On the first launch, `npx -y github:4kwang17/rigcast-mcp` must download and install the package and its dependencies before the server can answer.

Before adding rigcast to a client, run this once in a terminal:

```
npx -y github:4kwang17/rigcast-mcp doctor
```

It fills the npx cache and checks Chrome, WebGL and ffmpeg. Alternatively, raise `MCP_TIMEOUT` (e.g. `MCP_TIMEOUT=120000 claude`).

Measured once, on 2026-12-17, with `node scripts/bench-first-try.mjs npxstart <packed tgz> <empty npm cache>` from `/`. This is a first launch from the packed tarball, with no git clone. The client's `initialize` request hit the SDK's 60 s timeout while npm was still downloading tarballs: the registry answered metadata requests in 0.2-3.6 s each, and some tarballs took up to 30 s that day. So a first launch can take longer than the 30 s `MCP_TIMEOUT`.

How long a client start takes once the cache is filled was not measured. The run was stopped because it held the shared heavy-job lock while waiting on the network.

## Tests

`test/first-try.test.mjs` has one test per bug, each named after it. All are listed below, with what each checks:

- **`missing_ffmpeg_fails_fast`:** `isError` with brew / winget / apt within 3 s; a stub ffmpeg that crashes mid-stream gives `isError` within 5 s.
- **`tilde_path_written_to_cwd`:** with the server in `/` and a temporary `HOME`, `~/kyu` is written there and renders from `~/kyu/kyu.json`. A missing relative model names the path tried. From a writable project folder, relative paths still resolve against it.
- **`video_background_crashes_preview`:** an MP4 background with audio gives `nb_read_frames == frames` and no audio stream; a missing background names its absolute path.
- **`sdk_default_timeout_kills_long_render`:** `running`, then `render_status`, then the usual result keys.
- **`retry_after_timeout_attaches`:** after a client `-32001`, the identical call returns `running` and finishes. The server log shows one Chrome launch and one job.
- **`rank_vowels_relabel_steady_vowel`:** a steady /a/ with `ああああ` reads `a` on at least 90% of frames; あいうえお reads at least 80% per-frame correct.
- **`missing_srt_path_read_as_srt_text`:** a missing `.srt` path is an error naming it, not SRT text with no cues.
- **`outputs_in_model_folder_break_attach`:** outputs written next to the model do not change the job key; an edited texture does.
- **`ffprobe_required_for_backgrounds`:** the ffmpeg preflight and background detection work with `RIGCAST_FFPROBE` pointing to a missing file.

## Limits

- **Vowel accuracy on real speech is not measured.** The text-guided labels follow the line's text shares by construction, so wrong text gives wrong vowels.
- **Pre-warm numbers depend on the network:** the cold-start numbers come from one machine and one network on one day.
- **Untested hosts:** the `wait_s` default of 45 s assumes a host with a 60 s request timeout. A host with a shorter timeout gets `-32001` on the first long call. After that, the server answers within 75% of the learned timeout, and the identical retry attaches. Claude Desktop's own timeout was not measured here.
- **Live2D is still experimental and not render-tested.** It needs Live2D Cubism Core, which only the user can accept and fetch.

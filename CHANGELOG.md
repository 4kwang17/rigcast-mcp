# Changelog

Numbers below were measured on one Linux machine (20 cores, Intel iGPU through ANGLE, ffmpeg 8) on 2026-12-17; the
feature docs in `docs/features/` give the commands.

## Unreleased

### Added

- **`render_dialogue`**: two hosts, one script, one transparent clip ([docs/features/duet.md](docs/features/duet.md)).
  - Rule-based listener reactions: a strong partner emotion is mirrored 0.3 s into the line; nods come at sentence
    ends and voice pauses, at least 1.2 s apart; a mirrored emotion is released 0.5 s after the line.
  - Blink onsets are kept at least 6 frames apart. A speaker-labelled SRT is written.
  - Built-in hosts `builtin:kyu` and `builtin:tally`. The two hosts may be of different kinds (e.g. Spine + PSD).
  - The hosts render one after the other: the old parallel route peaked at 3,159–3,200 MiB summed RSS against
    1,654–1,696 MiB, for no speed gain. A dialogue costs about 1.15x a single-host render of the same size and length.
- **Licence-free characters** through `@livliv-dev/player` 0.7.2 (Apache-2.0): `.livliv` packages, layered PSDs and
  PNGTuber sets, with no Spine or Live2D code loaded (0 of 22 logged renders)
  ([docs/features/livliv.md](docs/features/livliv.md)).
  - `make_sample_rig {kind: "psd"}` (CLI `sample-rig <dir> --psd`) writes Kyu as an all-MIT 26-layer PSD.
- **Render jobs**: `render_clip` and `render_dialogue` answer `{status: "running", job_id}` after `wait_s` (default
  45 s); `render_status` returns the result; an identical retry attaches to the same job; one render runs at a time
  ([docs/features/first-try.md](docs/features/first-try.md)).
  - A 53.8 s clip that hit `-32001` at 60.0 s in 0.1.0 now completes through `render_status` (result at 90.6 s).
- `inspect_model` takes `out_dir` for its thumbnail. The CLI has a new `dialogue <job.json>` command.
- CI on GitHub Actions (Ubuntu, no GPU, SwiftShader), issue templates, CONTRIBUTING.md and a social preview image.

### Changed

- Vowel shapes from voice audio use LPC formants, and the line's text sets the vowel shares. On a synthetic
  あいうえお test, per-frame accuracy went from 0.267–0.483 to 0.917. With wrong text, the vowels follow the text.
- Paths: `~` means the home folder. Relative outputs from a server started in `/` or a read-only folder go under
  `~/rigcast-renders`. A missing input names every absolute path tried.
- Backgrounds: GIF and video backgrounds loop (0.1.0 failed with ffmpeg exit 8). A missing background file is an
  error instead of a silent slate colour.
- ffprobe is no longer needed at run time.
- The README hero is now a two-host clip made by one `render_dialogue` call; its GIF is cropped to the captions and
  the hosts, and the MP4 keeps the full short with the reaction strip.
- Node 22 or newer (Node 20 reached end of life in April 2026 and was never tested).

### Fixed

- Installed through `npx github:...`, every Spine 4.0, 4.1 and 4.2 rig failed to load ("IK Constraint not found",
  "Bone name must not be null"): npx ignores `package-lock.json`, and the caret ranges of the `spine-webgl-40/41/42`
  aliases all resolved to spine-webgl 4.3.14. The aliases now use tilde ranges, and a mismatched runtime is named in
  the error (`npx_spine_42_rig_got_43_runtime`). Present since 0.1.0; through npx, the hero call now gives the same
  frames as the lockfile install (619/619).
- A missing ffmpeg now fails in 0.007 s with install commands; in 0.1.0 the call hung.
- An ffmpeg that dies mid-stream fails in 0.47 s.
- A partner line shorter than the 0.3 s reaction delay left the listener's mirrored emotion on for 9.25 s
  (`short_partner_line_mirror_never_released`).
- On PSD characters, happy lines lost their lip sync: the importer's `smile` hides the talking mouth. Mouth-region
  r went from 0.181 to 0.767.
- A PSD or `.livliv` kept beside a Spine export read the Spine mapping file.
- `inspect_model` ignored `out_dir` (`inspect_model_ignored_out_dir`).
- `npm test` passed a folder to `node --test`, which Node 26 accepts and Node 22 (the CI version) reads as a missing
  module, so CI would have failed before running a test. It now passes the glob `test/*.test.mjs`.

### Honesty fixes

- Removed claims that were never tested: video-editor compatibility (CapCut, Premiere, Resolve, Final Cut) and
  Cubism 5.
- Live2D is marked experimental and never render-tested, with its four known defects listed.
- Neutral "memorial-lobby-style" naming replaces "Blue Archive-style"; that heuristic is tested on synthetic names
  only.
- The README states that rendering the Spine sample still falls under the Spine Runtimes License. Its positioning now
  cites SpineViewer, SuperSpineViewer and others instead of claiming that other tools "only show a model".

## 0.1.0

- First release: headless Spine 3.8–4.3 (and untested Live2D) talking-host renderer over MCP: `list_presets`,
  `inspect_model`, `analyze_script`, `render_clip`, `render_still`, `make_sample_rig`; WebM VP9 alpha, ProRes 4444,
  PNG sequence and preview MP4.

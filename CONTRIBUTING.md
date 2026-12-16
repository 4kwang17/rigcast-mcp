# Contributing to rigcast-mcp

Thanks for helping. rigcast is a small project with a few firm rules; they keep it safe to share and honest about
what it does.

## Setup

```bash
git clone https://github.com/4kwang17/rigcast-mcp && cd rigcast-mcp
npm install && npm run build
node dist/cli.js doctor       # Chrome, WebGL, ffmpeg
npm test
```

You need Node 22+, ffmpeg with `libvpx-vp9`, `prores_ks` and `libx264`, and Google Chrome (or
`node dist/cli.js install-browser`). Without them, `RIGCAST_SKIP_RENDER_TESTS=1 npm test` runs only the rule tests.
CI runs the whole suite on Ubuntu without a GPU (`RIGCAST_GL=swiftshader`).

`dist/` is committed so that `npx github:4kwang17/rigcast-mcp` works without a build step. Run `npm run build` and
commit `dist/` together with your `src/` change; CI fails when they differ.

## Rules for changes

- **No paid services and no LLM calls inside the server.** The MCP client's model is the brain: expose a structured
  argument (an emotion, a motion, a reaction) and keep a deterministic, rule-based default.
- **No third-party assets in the repository.** No game rips, no Live2D or Spine sample models, no Cubism Core, no
  fonts, no commercial music. A fetch-on-demand script with a clear licence note is fine. Keep committed media small
  (each file under 4 MB).
- **Determinism.** Renders step the animation clock per frame. Anything random takes a seed. If a change touches
  drawing, check that the same call still gives the same decoded-frame md5 list twice.
- **Lean tests.** One test per rule, plus one regression test for each rule bug, named after the bug
  (`short_partner_line_mirror_never_released`). Do not test labels or layout geometry. Render tests stay tiny
  (360x480, about a second of video).
- **Claims need measurements.** A README or tool-description claim states what was measured, how, and on what. If a
  path was not tested (Live2D, a specific video editor), say so.

## Pull requests

Describe what changed and how you checked it: the commands you ran, their numbers, and anything you could not test.
For rendering changes, attach a frame or a short GIF of the output.

## Reporting bugs

Use the bug template and include the output of `npx -y github:4kwang17/rigcast-mcp doctor`. Never attach a character
you do not have the right to share; a mapping file and the tool call are usually enough.

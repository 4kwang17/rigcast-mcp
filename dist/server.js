import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { EMOTIONS } from './emotion.js';
import { PRESETS } from './presets.js';
import { inspectModel, renderClip, renderStill, buildTimeline } from './render.js';
import { timeScript } from './script.js';
import { loadMapping, emotionAction } from './mapping.js';
import { resolveCharacter } from './model.js';
import { makeSampleRig } from './mascot.js';
import { makeKyuPsd } from './livliv.js';
import { registerDialogueTool } from './dialogue.js';
import { SPINE_RUNTIMES } from './runtimes.js';
import { PKG_ROOT, backgroundPath, cacheDir, inputPath, outputPath, resolveScriptPaths } from './paths.js';
import { classifyBackground, ensureFfmpeg } from './encode.js';
import { getJob, inputStamps, jobAnswer, startJob } from './jobs.js';
const VERSION = JSON.parse(readFileSync(`${PKG_ROOT}/package.json`, 'utf8')).version;
const emotionEnum = z.enum(EMOTIONS);
const lineSchema = z.object({
    text: z.string().describe('What the character says. Used for emotion tagging, timing (when there is no audio) and text-driven lip sync.'),
    audio: z.string().optional().describe('Path to this line\'s voice file (wav/mp3/ogg/flac/m4a). Lip sync follows it; it is mixed into the output audio. The line lasts as long as the audio.'),
    start: z.number().min(0).optional().describe('Start time in seconds. Default: right after the previous line plus `gap`.'),
    duration: z.number().positive().optional().describe('Seconds for a line without audio. Default: estimated from the text.'),
    emotion: emotionEnum.optional().describe('Your own emotion call for this line. Wins over the built-in KR/JP/EN lexicon.'),
    intensity: z.number().min(0).max(1).optional().describe('0..1 strength of the emotion (Spine: mix alpha of the emotion animation).'),
    motion: z.string().optional().describe('A gesture to play when the line starts: a key from the mapping\'s "motions", a raw Spine animation name, a Live2D "Group" / "Group:index", or for LivLiv / PSD / PNGTuber characters one of nod, shake, tilt, hop, shy.'),
    expression: z.string().optional().describe('Raw override: Spine animation or Live2D expression name to show instead of the emotion mapping.'),
});
const scriptSchema = z.object({
    lines: z.array(lineSchema).optional().describe('The lines, in order. With `srt`, these are optional per-cue overrides (same index as the SRT cue).'),
    audio: z.string().optional().describe('One voice file for the whole clip (use with `srt`). Lip sync follows it.'),
    srt: z.string().optional().describe('SRT subtitle file path, or the SRT text itself (anything containing "-->"). Cue times become line times.'),
    lang: z.enum(['auto', 'ko', 'ja', 'en']).optional().describe('Language for emotion/lip-sync rules. Default auto-detects per line.'),
    gap: z.number().min(0).optional().describe('Seconds of silence between lines without explicit start. Default 0.35.'),
    lead_in: z.number().min(0).optional().describe('Seconds before the first line. Default 0.4.'),
    tail: z.number().min(0).optional().describe('Seconds after the last line. Default 0.6.'),
    trim_silence: z.boolean().optional().describe('Cut leading/trailing silence from each line\'s audio before timing and mixing (default true; TTS output often starts with a long pause).'),
}).describe('Script: `lines` (each optionally with its own audio), or `audio` + `srt`.');
const placementSchema = z.object({
    height: z.number().positive().max(3).optional().describe('Fraction of the canvas height the visible character takes.'),
    crop: z.number().min(0.05).max(1).optional().describe('Fraction of the character kept from the top: 1 full body, ~0.58 bust-up.'),
    anchor_x: z.enum(['left', 'center', 'right']).optional(),
    anchor_y: z.enum(['top', 'center', 'bottom']).optional(),
    margin_x: z.number().optional().describe('Fraction of canvas width.'),
    margin_y: z.number().optional().describe('Fraction of canvas height.'),
    offset_x: z.number().optional().describe('Shift as a fraction of canvas width (after anchoring).'),
    offset_y: z.number().optional().describe('Shift as a fraction of canvas height.'),
    zoom: z.number().positive().optional().describe('Extra scale on top of the fit.'),
}).describe('Override the preset placement.');
const modelArgs = {
    model: z.string().describe('Path to the character, or a folder holding one: a Spine skeleton (.skel / .skel.bytes / .json, atlas next to it; Spine 3.8-4.3); a LivLiv package (.livliv) or its unpacked folder; a layered .psd; a PNGTuber set (a folder, or one of its pictures, with *closed.png and *open.png, optional *blink*.png); or a Live2D .model3.json / .moc3 (experimental: Cubism 4 framework via pixi-live2d-display, not render-tested). LivLiv packages, PSDs and PNGTuber sets play through @livliv-dev/player (Apache-2.0) with no Spine or Live2D code. Absolute or \'~/...\' paths are safest; relative paths resolve against the server\'s working directory.'),
    atlas: z.string().optional().describe('Spine .atlas path if it is not next to the skeleton with the same name.'),
    mapping: z.union([z.string(), z.record(z.string(), z.any())]).optional().describe('Mapping JSON path or inline object (see inspect_model\'s proposed_mapping). Default: <model>.rigcast.json next to the model, else auto-detected.'),
    preset: z.enum(Object.keys(PRESETS)).optional().describe('Canvas + placement preset (see list_presets). Default shorts-bust.'),
    width: z.number().int().optional().describe('Custom canvas width (even).'),
    height: z.number().int().optional().describe('Custom canvas height (even).'),
    placement: placementSchema.optional(),
    seed: z.number().int().optional().describe('Seed for blink timing / idle choice. Same seed, same frames.'),
};
function placementOf(p) {
    if (!p)
        return undefined;
    const o = {};
    const map = { anchor_x: 'anchorX', anchor_y: 'anchorY', margin_x: 'marginX', margin_y: 'marginY', offset_x: 'offsetX', offset_y: 'offsetY' };
    for (const [k, v] of Object.entries(p))
        if (v !== undefined)
            o[map[k] || k] = v;
    return o;
}
const text = (o) => ({ type: 'text', text: JSON.stringify(o, null, 2) });
const image = (path) => ({ type: 'image', data: readFileSync(path).toString('base64'), mimeType: 'image/png' });
const fail = (e) => ({ isError: true, content: [{ type: 'text', text: `rigcast error: ${e?.message || e}` }] });
/** Model, atlas and mapping file arguments as absolute paths ('~' expanded; a missing file names the path tried). */
function modelPaths(a) {
    return {
        model: inputPath(a.model, 'model'),
        atlas: a.atlas ? inputPath(a.atlas, 'atlas') : undefined,
        mapping: typeof a.mapping === 'string' ? inputPath(a.mapping, 'mapping') : a.mapping,
    };
}
const outputsExist = (r) => Object.values(r?.outputs ?? {}).every((p) => typeof p === 'string' && existsSync(p));
const waitArg = z.number().min(0).max(600).optional();
export function createServer() {
    const server = new McpServer({ name: 'rigcast', version: VERSION });
    server.registerTool('list_presets', {
        title: 'List presets',
        description: 'Lists canvas/placement presets, output formats, emotion labels, supported character formats (Spine versions, LivLiv / PSD / PNGTuber, experimental Live2D) and the mapping file format. Call this first if you are unsure what to pass to render_clip or render_dialogue.',
        inputSchema: {},
    }, async () => ({
        content: [text({
                presets: Object.fromEntries(Object.entries(PRESETS).map(([k, p]) => [k, { size: [p.width, p.height], description: p.description, placement: p.placement }])),
                formats: {
                    webm: 'WebM: VP9 with alpha + Opus audio. ffprobe shows codec vp9, pix_fmt yuv420p and tag alpha_mode=1; decoding with libvpx-vp9 gives yuva420p. Import into specific video editors is not tested.',
                    mov: 'QuickTime: ProRes 4444 with alpha (prores_ks from yuva444p10le; ffprobe shows profile 4444, pix_fmt yuva444p12le) + 16-bit PCM audio. Import into specific video editors is not tested.',
                    png: 'RGBA PNG sequence folder (frame_00000.png ...), audio as a separate WAV.',
                    preview: 'H.264 MP4 (yuv420p, no alpha) over `background` (colour, "checker", image, GIF or video) for a quick look.',
                },
                emotions: EMOTIONS,
                spine_versions: Object.fromEntries(Object.entries(SPINE_RUNTIMES).map(([k, v]) => [k, v.source])),
                live2d: 'experimental: Cubism 4 framework via pixi-live2d-display, not render-tested. Needs Live2D Cubism Core, which the user fetches after accepting its license.',
                livliv: 'LivLiv packages (.livliv or folder), layered PSDs and PNGTuber sets through @livliv-dev/player 0.7.2 (Apache-2.0); no Spine or Live2D code is loaded. Emotions map to LivLiv expression ids (happy -> smile/laugh, embarrassed -> shy, angry -> angry/puffed, sad, surprised); a missing id is named in a warning. A PSD import creates smile, laugh, shy, starry_eyes and puffed only.',
                dialogue_layouts: 'render_dialogue: duo-shorts (1080x1920) and duo-wide (1920x1080), two hosts that never overlap.',
                mapping_format: {
                    idle: 'Spine animation looped on track 0',
                    emotions: '{ happy: {animation, track?, loop?, mix?, alpha?} | {expression, motion?: {group, index}} , ... }',
                    motions: '{ name: action } gestures a line can request with `motion`',
                    mouth: '{mode:"parameter", openParam, formParam?} | {mode:"attachment", slot, half?, open?, closed?, vowels?:{a,i,u,e,o}} | {mode:"animation", animation, track?, style:"alpha"|"scrub"} | {mode:"bone", bone, property, min, max}',
                    blink: '{animation, track?, interval?: [min, max] seconds}',
                    livliv: '{kind:"livliv", emotions:{happy:{expression:"smile"}, ...}, motions:{nod:{motion:{group:"nod", index:0}}}, mouth:{mode:"parameter", openParam:"mouthOpen", formParam:"vowel"}}; saved as <file>.rigcast.json (the whole file name, e.g. hero.psd.rigcast.json)',
                    other: 'skin, pma, hideSlots[], frame {x,y,width,height}, defaultMix',
                },
            })],
    }));
    server.registerTool('inspect_model', {
        title: 'Inspect a character model',
        description: 'Loads a character in headless Chromium and reports what it has (Spine: version, animations, skins, slots with attachments, bones, premultiplied alpha; LivLiv / PSD / PNGTuber: expressions, license, author, watermark, and which expressions hide the talking mouth; Live2D: parameters, expressions, motion groups), plus a proposed mapping (idle, emotion→animation/expression, mouth control, blink, gestures) guessed from names such as idle/talk/smile/angry/sad/surprise/mouth and memorial-lobby-style Talk_xx_M / Talk_xx_A tracks (that naming heuristic is tested on synthetic names only), or from LivLiv\'s standard expression ids. Review the proposal, fix it, and pass it as `mapping` (or save it with save_mapping). Returns a small thumbnail of the idle pose over a checkerboard.',
        inputSchema: {
            model: modelArgs.model,
            atlas: modelArgs.atlas,
            mapping: modelArgs.mapping,
            save_mapping: z.union([z.boolean(), z.string()]).optional().describe('true: write the proposed mapping to <model>.rigcast.json next to the model; a string: write it to that path.'),
            thumbnail: z.boolean().optional().describe('Include a thumbnail image (default true).'),
            out_dir: z.string().optional().describe('Folder for the thumbnail PNG (\'~/...\' works). Default $RIGCAST_OUT_DIR or ~/rigcast-renders.'),
        },
    }, async (a) => {
        try {
            if (a.thumbnail !== false)
                await ensureFfmpeg();
            const saveMapping = typeof a.save_mapping === 'string' ? outputPath(a.save_mapping) : a.save_mapping;
            if (typeof saveMapping === 'string')
                mkdirSync(dirname(saveMapping), { recursive: true });
            const r = await inspectModel({ ...modelPaths(a), saveMapping, thumbnail: a.thumbnail, outDir: outputPath(a.out_dir) });
            const content = [text(r)];
            if (r.thumbnail)
                content.push(image(r.thumbnail));
            return { content };
        }
        catch (e) {
            return fail(e);
        }
    });
    server.registerTool('analyze_script', {
        title: 'Analyze a script',
        description: 'Dry run without rendering: resolves line timing (from audio length, SRT, explicit start, or a text-length estimate), tags each line with a rule-based emotion (KR/JP/EN lexicon, emoji, laughter/crying marks, then punctuation; your per-line `emotion` always wins) and, if `model` is given, shows which animation/expression each line will trigger. Use it to check and correct emotions before render_clip.',
        inputSchema: {
            script: scriptSchema,
            model: modelArgs.model.optional(),
            mapping: modelArgs.mapping,
        },
    }, async (a) => {
        try {
            const script = resolveScriptPaths(a.script);
            if (script.audio || script.lines?.some((l) => l.audio))
                await ensureFfmpeg();
            const ts = await timeScript(script);
            let mapping = null;
            let kind = null;
            if (a.model) {
                const mp = modelPaths({ model: a.model, mapping: a.mapping });
                const f = resolveCharacter(mp.model);
                kind = f.kind;
                mapping = loadMapping(mp.mapping ?? null, f.mappingPath);
            }
            const lines = ts.lines.map((l) => {
                const res = { index: l.index, text: l.text, start: l.start, end: l.end, timing: l.timing, lang: l.emo.lang, emotion: l.emo.emotion, intensity: l.emo.intensity, source: l.emo.source, reasons: l.emo.reasons, audio: l.audio };
                if (mapping) {
                    const { action, used } = emotionAction(mapping, l.emo.emotion);
                    res.mapped = { emotion_used: used, action };
                }
                return res;
            });
            const notes = [];
            if (a.model && !mapping)
                notes.push('no mapping file yet: call inspect_model to get a proposal (render_clip would auto-detect one)');
            if (mapping && kind) {
                const tl = buildTimeline(ts, kind, mapping, {}, 30);
                notes.push(...tl.warnings);
            }
            return { content: [text({ duration: ts.duration, lines, warnings: [...ts.warnings, ...notes] })] };
        }
        catch (e) {
            return fail(e);
        }
    });
    server.registerTool('render_clip', {
        title: 'Render a talking character clip',
        description: 'Renders the character performing a script into transparent video: emotion → animation/expression switching, gestures, blinking, and lip sync from each line\'s voice audio (RMS envelope with attack/release; vowel shapes from LPC formants with the line text\'s vowel shares, or from spectral bands without text) or, without audio, from the text\'s syllables. Rendering is offline (the animation clock is stepped per frame); Spine and LivLiv / PSD / PNGTuber renders gave identical frames across runs on the same machine and GL backend; Live2D is experimental and not render-tested. Outputs (pick with `formats`): webm (VP9 alpha), mov (ProRes 4444 alpha), png sequence, preview mp4 over a background; plus the mixed WAV and a timeline JSON (line times, emotions, cues) for captions. Returns file paths and timing. Typical cost: a few seconds of wall time per second of 1080x1920 video. Long renders keep running in the background: if the render is not finished after `wait_s` seconds this returns {status: "running", job_id, progress, eta_s, planned_outputs}; then call render_status with the job_id. An identical call (same arguments, unchanged input files) attaches to the running or finished job instead of rendering twice. One render runs at a time; later ones wait with stage "queued".',
        inputSchema: {
            ...modelArgs,
            script: scriptSchema,
            fps: z.number().int().min(1).max(60).optional().describe('Frames per second. Default 30.'),
            formats: z.array(z.enum(['webm', 'mov', 'png', 'preview'])).optional().describe('Default ["webm", "preview"].'),
            background: z.string().optional().describe('Preview background: "#rrggbb", "checker", or the path of an image, GIF or video (GIFs and videos loop and are cut to the clip; their audio is not used). Default dark slate. A path that does not exist is an error. The webm / mov / png outputs are always transparent; "transparent" here gives a checkerboard preview.'),
            out_dir: z.string().optional().describe('Output folder (created if needed; \'~/...\' works). Default $RIGCAST_OUT_DIR or ~/rigcast-renders. A relative folder goes under the server\'s working directory, or under the default folder when that directory is \'/\' or read-only.'),
            name: z.string().optional().describe('Base file name. Default rigcast-<timestamp>.'),
            mouth_gain: z.number().positive().optional().describe('Multiply mouth opening (default 1).'),
            lip_lead_ms: z.number().optional().describe('Open the mouth this many ms before the sound (default 40).'),
            duration: z.number().positive().optional().describe('Force the clip length in seconds.'),
            wait_s: waitArg.describe('Seconds to wait for the render before answering with {status: "running", job_id}. Default 45 (under the 60 s request timeout many MCP clients use), max 600. The render continues either way.'),
        },
    }, async (a, extra) => {
        try {
            await ensureFfmpeg();
            const mp = modelPaths(a);
            const script = resolveScriptPaths(a.script);
            const background = backgroundPath(a.background);
            if (background)
                classifyBackground(background); // a file that ffmpeg cannot read fails here, before Chrome starts
            const opts = {
                ...mp, preset: a.preset, width: a.width, height: a.height,
                placement: placementOf(a.placement), seed: a.seed, script: script, fps: a.fps, formats: a.formats,
                background, outDir: outputPath(a.out_dir), name: a.name, mouthGain: a.mouth_gain, lipLeadMs: a.lip_lead_ms, duration: a.duration,
            };
            // colours, SRT text and absent files are skipped
            const stamps = inputStamps([mp.model, mp.atlas, typeof mp.mapping === 'string' ? mp.mapping : undefined, background, script.audio, script.srt, ...(script.lines || []).map((l) => l.audio)], mp.model);
            const { job } = startJob('render_clip', { ...opts, stamps }, (onProgress) => renderClip(opts, { onProgress }), { reusable: outputsExist });
            return await jobAnswer(job, a.wait_s ?? 45, extra);
        }
        catch (e) {
            return fail(e);
        }
    });
    server.registerTool('render_status', {
        title: 'Wait for a render job',
        description: 'Waits up to `wait_s` seconds for a render_clip or render_dialogue job that answered {status: "running", job_id} and returns the same result that tool returns when it finishes (output paths, frames, lines, timing), or {status: "running", ...} again with progress and eta_s. Jobs run in the server process: they keep going when a request times out, stay available for 30 minutes after finishing, and are lost if the server restarts.',
        inputSchema: {
            job_id: z.string().describe('The job_id from a render_clip or render_dialogue answer with status "running".'),
            wait_s: waitArg.describe('Seconds to wait before answering "running" again. Default 45, max 600.'),
        },
    }, async (a, extra) => {
        const job = getJob(a.job_id);
        if (!job)
            return fail(`unknown job_id "${a.job_id}". Jobs live in the server process: they are kept for 30 minutes after finishing and are lost when the server restarts. Call render_clip again.`);
        return jobAnswer(job, a.wait_s ?? 45, extra);
    });
    server.registerTool('render_still', {
        title: 'Render one frame',
        description: 'Renders a single frame for a quick check of framing, an emotion pose or a mouth shape, and returns it as an image (over a checkerboard by default, so transparency is visible) plus the full-size transparent PNG path. Use it to verify a mapping before a long render_clip.',
        inputSchema: {
            ...modelArgs,
            emotion: emotionEnum.optional().describe('Emotion to show (through the mapping).'),
            expression: z.string().optional().describe('Raw Spine animation / Live2D expression name instead of an emotion.'),
            motion: z.string().optional().describe('Gesture to start at time 0.'),
            time: z.number().min(0).max(30).optional().describe('Seconds of animation before the frame is taken. Default 0.8.'),
            mouth_open: z.number().min(0).max(1).optional().describe('Mouth opening 0..1. Default 0.'),
            vowel: z.enum(['a', 'i', 'u', 'e', 'o']).optional(),
            background: z.string().optional().describe('"checker" (default), "transparent", "#rrggbb", or the path of an image (or the first frame of a GIF / video).'),
            out_dir: z.string().optional().describe('Output folder (\'~/...\' works). Default $RIGCAST_OUT_DIR or ~/rigcast-renders.'),
            name: z.string().optional(),
        },
    }, async (a) => {
        try {
            await ensureFfmpeg();
            const background = backgroundPath(a.background);
            if (background)
                classifyBackground(background);
            const r = await renderStill({
                ...modelPaths(a), preset: a.preset, width: a.width, height: a.height,
                placement: placementOf(a.placement), seed: a.seed, emotion: a.emotion, expression: a.expression, motion: a.motion,
                time: a.time, mouthOpen: a.mouth_open, vowel: a.vowel, background, outDir: outputPath(a.out_dir), name: a.name,
            });
            return { content: [text(r), image(r.thumb)] };
        }
        catch (e) {
            return fail(e);
        }
    });
    server.registerTool('make_sample_rig', {
        title: 'Create the sample mascot',
        description: 'Writes "Kyu", rigcast\'s own original mascot (MIT licensed, drawn procedurally), to try rigcast without any third-party model. kind "spine" (default): a Spine 4.2 JSON + atlas + PNG with a ready mapping file (idle, talk, happy, sad, angry, surprised, embarrassed, thinking, blink, nod, wave, per-vowel mouth attachments); rendering it loads Esoteric\'s Spine runtime, whose license asks each user to hold a Spine Editor license. kind "psd": the same character as a 26-layer PSD, played by @livliv-dev/player (Apache-2.0) with no Spine or Live2D code: the licence-free route. The PSD shows happy, embarrassed, neutral and thinking; sad, angry and surprised are not created by the PSD importer, so those lines fall back (a warning names them).',
        inputSchema: {
            out_dir: z.string().describe('Folder to write the sample into (\'~/...\' works). spine: kyu.json, kyu.atlas, kyu.png, kyu.rigcast.json. psd: kyu.psd and LICENSE-kyu.txt. A relative folder goes under the server\'s working directory, or under ~/rigcast-renders when that directory is \'/\' or read-only.'),
            kind: z.enum(['spine', 'psd']).optional().describe('"spine" (default) or "psd" (licence-free route, see above).'),
        },
    }, async (a) => {
        try {
            await ensureFfmpeg();
            const dir = outputPath(a.out_dir);
            if (a.kind !== 'psd')
                return { content: [text(await makeSampleRig(dir))] };
            // the PSD is cut from the Spine rig's atlas, so the rig is drawn into a private folder first and then removed
            const tmp = mkdtempSync(join(cacheDir('tmp'), 'kyu-'));
            try {
                await makeSampleRig(tmp);
                const r = await makeKyuPsd(tmp, join(dir, 'kyu.psd'));
                return { content: [text({ ...r, model: r.psd, note: 'Pass the psd path as `model`. The first render imports it once into a cached LivLiv package (about 1 s); a mapping is proposed from its expressions, or save one with inspect_model (kyu.psd.rigcast.json).' })] };
            }
            finally {
                rmSync(tmp, { recursive: true, force: true });
            }
        }
        catch (e) {
            return fail(e);
        }
    });
    registerDialogueTool(server);
    return server;
}
export async function serveStdio() {
    const server = createServer();
    await server.connect(new StdioServerTransport());
}

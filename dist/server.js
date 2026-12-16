import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { EMOTIONS } from './emotion.js';
import { PRESETS } from './presets.js';
import { inspectModel, renderClip, renderStill, buildTimeline } from './render.js';
import { timeScript } from './script.js';
import { loadMapping, emotionAction } from './mapping.js';
import { resolveModel } from './model.js';
import { makeSampleRig } from './mascot.js';
import { SPINE_RUNTIMES } from './runtimes.js';
import { PKG_ROOT } from './paths.js';
const VERSION = JSON.parse(readFileSync(`${PKG_ROOT}/package.json`, 'utf8')).version;
const emotionEnum = z.enum(EMOTIONS);
const lineSchema = z.object({
    text: z.string().describe('What the character says. Used for emotion tagging, timing (when there is no audio) and text-driven lip sync.'),
    audio: z.string().optional().describe('Path to this line\'s voice file (wav/mp3/ogg/flac/m4a). Lip sync follows it; it is mixed into the output audio. The line lasts as long as the audio.'),
    start: z.number().min(0).optional().describe('Start time in seconds. Default: right after the previous line plus `gap`.'),
    duration: z.number().positive().optional().describe('Seconds for a line without audio. Default: estimated from the text.'),
    emotion: emotionEnum.optional().describe('Your own emotion call for this line. Wins over the built-in KR/JP/EN lexicon.'),
    intensity: z.number().min(0).max(1).optional().describe('0..1 strength of the emotion (Spine: mix alpha of the emotion animation).'),
    motion: z.string().optional().describe('A gesture to play when the line starts: a key from the mapping\'s "motions", a raw Spine animation name, or a Live2D "Group" / "Group:index".'),
    expression: z.string().optional().describe('Raw override: Spine animation or Live2D expression name to show instead of the emotion mapping.'),
});
const scriptSchema = z.object({
    lines: z.array(lineSchema).optional().describe('The lines, in order. With `srt`, these are optional per-cue overrides (same index as the SRT cue).'),
    audio: z.string().optional().describe('One voice file for the whole clip (use with `srt`). Lip sync follows it.'),
    srt: z.string().optional().describe('SRT subtitle file path, or the SRT text itself. Cue times become line times.'),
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
    model: z.string().describe('Absolute path to a Spine skeleton (.skel / .skel.bytes / .json, atlas next to it) or a Live2D .model3.json / .moc3, or a folder holding one.'),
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
export function createServer() {
    const server = new McpServer({ name: 'rigcast', version: VERSION });
    server.registerTool('list_presets', {
        title: 'List presets',
        description: 'Lists canvas/placement presets, output formats, emotion labels, supported Spine versions and the mapping file format. Call this first if you are unsure what to pass to render_clip.',
        inputSchema: {},
    }, async () => ({
        content: [text({
                presets: Object.fromEntries(Object.entries(PRESETS).map(([k, p]) => [k, { size: [p.width, p.height], description: p.description, placement: p.placement }])),
                formats: {
                    webm: 'VP9 with alpha (yuva420p) + Opus audio. Remotion / browsers / CapCut desktop.',
                    mov: 'ProRes 4444 with alpha (yuva444p10le) + PCM audio. Premiere / Resolve / Final Cut.',
                    png: 'RGBA PNG sequence folder (frame_00000.png ...), audio as a separate WAV.',
                    preview: 'H.264 MP4 over `background` (colour, image or "checker") for a quick look.',
                },
                emotions: EMOTIONS,
                spine_versions: Object.fromEntries(Object.entries(SPINE_RUNTIMES).map(([k, v]) => [k, v.source])),
                live2d: 'Cubism 4/5 .model3.json via pixi-live2d-display; needs Live2D Cubism Core fetched by the user (license acceptance).',
                mapping_format: {
                    idle: 'Spine animation looped on track 0',
                    emotions: '{ happy: {animation, track?, loop?, mix?, alpha?} | {expression, motion?: {group, index}} , ... }',
                    motions: '{ name: action } gestures a line can request with `motion`',
                    mouth: '{mode:"parameter", openParam, formParam?} | {mode:"attachment", slot, half?, open?, closed?, vowels?:{a,i,u,e,o}} | {mode:"animation", animation, track?, style:"alpha"|"scrub"} | {mode:"bone", bone, property, min, max}',
                    blink: '{animation, track?, interval?: [min, max] seconds}',
                    other: 'skin, pma, hideSlots[], frame {x,y,width,height}, defaultMix',
                },
            })],
    }));
    server.registerTool('inspect_model', {
        title: 'Inspect a character model',
        description: 'Loads a Spine or Live2D model in headless Chromium and reports what it has (Spine: version, animations, skins, slots with attachments, bones, premultiplied alpha; Live2D: parameters, expressions, motion groups), plus a proposed mapping (idle, emotion→animation/expression, mouth control, blink, gestures) guessed from names such as idle/talk/smile/angry/sad/surprise/mouth and Blue Archive-style Talk_01_M / Talk_01_A. Review the proposal, fix it, and pass it as `mapping` (or save it with save_mapping). Returns a small thumbnail of the idle pose over a checkerboard.',
        inputSchema: {
            model: modelArgs.model,
            atlas: modelArgs.atlas,
            mapping: modelArgs.mapping,
            save_mapping: z.union([z.boolean(), z.string()]).optional().describe('true: write the proposed mapping to <model>.rigcast.json next to the model; a string: write it to that path.'),
            thumbnail: z.boolean().optional().describe('Include a thumbnail image (default true).'),
        },
    }, async (a) => {
        try {
            const r = await inspectModel({ model: a.model, atlas: a.atlas, mapping: a.mapping, saveMapping: a.save_mapping, thumbnail: a.thumbnail });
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
            const ts = await timeScript(a.script);
            let mapping = null;
            let kind = null;
            if (a.model) {
                const f = resolveModel(a.model);
                kind = f.kind;
                mapping = loadMapping(a.mapping ?? null, f.mappingPath);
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
        description: 'Renders the character performing a script into transparent video: emotion → animation/expression switching, gestures, blinking, and lip sync from each line\'s voice audio (RMS envelope with attack/release + vowel shape from spectral bands) or, without audio, from the text\'s syllables. Rendering is offline and deterministic (the animation clock is stepped per frame). Outputs (pick with `formats`): webm (VP9 alpha), mov (ProRes 4444 alpha), png sequence, preview mp4 over a background; plus the mixed WAV and a timeline JSON (line times, emotions, cues) for captions. Returns file paths and timing. Typical cost: a few seconds of wall time per second of 1080x1920 video.',
        inputSchema: {
            ...modelArgs,
            script: scriptSchema,
            fps: z.number().int().min(1).max(60).optional().describe('Frames per second. Default 30.'),
            formats: z.array(z.enum(['webm', 'mov', 'png', 'preview'])).optional().describe('Default ["webm", "preview"].'),
            background: z.string().optional().describe('Preview background: "#rrggbb", "checker" or an image path. Default dark slate.'),
            out_dir: z.string().optional().describe('Output folder. Default $RIGCAST_OUT_DIR or ~/rigcast-renders.'),
            name: z.string().optional().describe('Base file name. Default rigcast-<timestamp>.'),
            mouth_gain: z.number().positive().optional().describe('Multiply mouth opening (default 1).'),
            lip_lead_ms: z.number().optional().describe('Open the mouth this many ms before the sound (default 40).'),
            duration: z.number().positive().optional().describe('Force the clip length in seconds.'),
        },
    }, async (a) => {
        try {
            const r = await renderClip({
                model: a.model, atlas: a.atlas, mapping: a.mapping, preset: a.preset, width: a.width, height: a.height,
                placement: placementOf(a.placement), seed: a.seed, script: a.script, fps: a.fps, formats: a.formats,
                background: a.background, outDir: a.out_dir, name: a.name, mouthGain: a.mouth_gain, lipLeadMs: a.lip_lead_ms, duration: a.duration,
            });
            return { content: [text(r)] };
        }
        catch (e) {
            return fail(e);
        }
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
            background: z.string().optional().describe('"checker" (default), "transparent", "#rrggbb" or an image path.'),
            out_dir: z.string().optional(),
            name: z.string().optional(),
        },
    }, async (a) => {
        try {
            const r = await renderStill({
                model: a.model, atlas: a.atlas, mapping: a.mapping, preset: a.preset, width: a.width, height: a.height,
                placement: placementOf(a.placement), seed: a.seed, emotion: a.emotion, expression: a.expression, motion: a.motion,
                time: a.time, mouthOpen: a.mouth_open, vowel: a.vowel, background: a.background, outDir: a.out_dir, name: a.name,
            });
            return { content: [text(r), image(r.thumb)] };
        }
        catch (e) {
            return fail(e);
        }
    });
    server.registerTool('make_sample_rig', {
        title: 'Create the sample mascot rig',
        description: 'Writes "Kyu", rigcast\'s own original mascot (Spine 4.2 JSON + atlas + PNG, MIT licensed, drawn procedurally), with a ready mapping file: idle, talk, happy, sad, angry, surprised, embarrassed, thinking, blink, nod, wave, and per-vowel mouth attachments. Use it to try rigcast without any third-party model.',
        inputSchema: {
            out_dir: z.string().describe('Folder to write kyu.json, kyu.atlas, kyu.png and kyu.rigcast.json into.'),
        },
    }, async (a) => {
        try {
            return { content: [text(await makeSampleRig(a.out_dir))] };
        }
        catch (e) {
            return fail(e);
        }
    });
    return server;
}
export async function serveStdio() {
    const server = createServer();
    await server.connect(new StdioServerTransport());
}

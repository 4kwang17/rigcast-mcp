export const VOWEL_FORM = { a: 0.15, i: 0.9, u: -0.8, e: 0.55, o: -0.55 };
const VOWEL_OPEN = { a: 1, o: 0.8, e: 0.7, i: 0.5, u: 0.45 };
export function emptyTrack(frames) {
    return { open: new Float32Array(frames), form: new Float32Array(frames), vowel: new Array(frames).fill(null) };
}
/** One-pole follower: fast opening, slower closing. Times in seconds. */
export function attackRelease(target, fps, attack = 0.035, release = 0.09) {
    const out = new Float32Array(target.length);
    const dt = 1 / fps;
    const ka = 1 - Math.exp(-dt / Math.max(attack, 1e-4));
    const kr = 1 - Math.exp(-dt / Math.max(release, 1e-4));
    let y = 0;
    for (let i = 0; i < target.length; i++) {
        const x = target[i];
        y += (x - y) * (x > y ? ka : kr);
        out[i] = y;
    }
    return out;
}
// ---------------------------------------------------------------- audio
function fftMag(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1)
            j ^= bit;
        j ^= bit;
        if (i < j) {
            [re[i], re[j]] = [re[j], re[i]];
            [im[i], im[j]] = [im[j], im[i]];
        }
    }
    for (let len = 2; len <= n; len <<= 1) {
        const ang = (-2 * Math.PI) / len;
        const wr = Math.cos(ang), wi = Math.sin(ang);
        for (let i = 0; i < n; i += len) {
            let cr = 1, ci = 0;
            for (let k = 0; k < len / 2; k++) {
                const a = i + k, b = a + len / 2;
                const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
                re[b] = re[a] - tr;
                im[b] = im[a] - ti;
                re[a] += tr;
                im[a] += ti;
                const nr = cr * wr - ci * wi;
                ci = cr * wi + ci * wr;
                cr = nr;
            }
        }
    }
}
function percentile(a, p) {
    if (!a.length)
        return -100;
    const s = [...a].sort((x, y) => x - y);
    return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * (s.length - 1))))];
}
/** Mouth curves from decoded voice PCM. */
export function mouthFromPcm(pcm, o) {
    const { fps, sr } = o;
    const frames = Math.ceil((pcm.length / sr) * fps);
    const N = sr >= 32000 ? 2048 : 1024;
    const lead = (o.leadMs ?? 40) / 1000;
    const db = new Array(frames);
    const bands = new Array(frames);
    const re = new Float64Array(N), im = new Float64Array(N);
    const hz = sr / N;
    const bin = (f) => Math.max(1, Math.min(N / 2 - 1, Math.round(f / hz)));
    const B = [bin(250), bin(800), bin(1500), bin(3200)];
    for (let f = 0; f < frames; f++) {
        const c = Math.round((f / fps + lead) * sr);
        let e = 0;
        for (let k = 0; k < N; k++) {
            const s = pcm[c - N / 2 + k] ?? 0;
            const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / (N - 1));
            re[k] = s * w;
            im[k] = 0;
            e += s * s;
        }
        db[f] = 10 * Math.log10(e / N + 1e-12);
        if (o.vowels !== false) {
            fftMag(re, im);
            const band = (a, b) => { let s = 0; for (let k = a; k < b; k++)
                s += re[k] * re[k] + im[k] * im[k]; return s; };
            bands[f] = [band(B[0], B[1]), band(B[1], B[2]), band(B[2], B[3])];
        }
    }
    const ref = percentile(db, 0.95);
    const floor = Math.max(-62, ref - 36);
    const target = db.map((d) => {
        if (d < floor + 4)
            return 0;
        const v = Math.min(1, Math.max(0, (d - floor) / Math.max(6, ref - floor - 2)));
        return Math.pow(v, 1.15);
    });
    const open = attackRelease(target, fps, o.attack, o.release);
    const form = new Float32Array(frames);
    const vowel = new Array(frames).fill(null);
    if (o.vowels !== false) {
        // Crude formant reading: more mid-band energy (F1) -> open vowel, more high-band energy (F2) -> front vowel.
        // Each frame is judged against this clip's own voiced frames, not fixed thresholds: absolute band ratios
        // depend on the speaker's pitch and the recording, and fixed cut-offs put most frames of a typical TTS
        // voice on 'u', the smallest mouth.
        const voiced = [];
        const ratio = new Array(frames);
        for (let f = 0; f < frames; f++) {
            if (open[f] < 0.15)
                continue;
            const [lo, mid, hi] = bands[f];
            const tot = lo + mid + hi + 1e-12;
            ratio[f] = [mid / tot, hi / tot];
            voiced.push(f);
        }
        const rankOf = (k) => {
            const s = voiced.map((f) => ratio[f][k]).sort((a, b) => a - b);
            return (x) => {
                let lo = 0, hi = s.length;
                while (lo < hi) {
                    const m = (lo + hi) >> 1;
                    if (s[m] <= x)
                        lo = m + 1;
                    else
                        hi = m;
                }
                return lo / Math.max(1, s.length);
            };
        };
        const midRank = rankOf(0), highRank = rankOf(1);
        let prev = null, hold = 0;
        for (let f = 0; f < frames; f++) {
            if (open[f] < 0.15) {
                vowel[f] = null;
                prev = null;
                continue;
            }
            const m = midRank(ratio[f][0]), h = highRank(ratio[f][1]);
            let v;
            if (m >= 0.6 && m >= h)
                v = 'a';
            else if (h >= 0.6)
                v = m >= 0.4 ? 'e' : 'i';
            else
                v = m + h < 0.6 ? 'u' : 'o';
            if (prev && v !== prev && hold < 2) {
                v = prev;
                hold++;
            }
            else {
                hold = v === prev ? hold + 1 : 0;
            }
            prev = v;
            vowel[f] = v;
            form[f] = Math.max(-1, Math.min(1, VOWEL_FORM[v] * 0.7 + (h - 0.5) * 0.6));
        }
    }
    return { open, form, vowel };
}
// ---------------------------------------------------------------- text only (no voice file)
const KO_MEDIAL = ['a', 'e', 'a', 'e', 'o', 'e', 'o', 'e', 'o', 'a', 'e', 'e', 'o', 'u', 'o', 'e', 'i', 'u', 'u', 'i', 'i'];
const KO_CLOSING_FINAL = new Set([16, 17, 26]); // ㅁ ㅂ ㅍ close the lips
const KANA_ROWS = [
    ['あかさたなはまやらわがざだばぱぁゃアカサタナハマヤラワガザダバパァャ', 'a'],
    ['いきしちにひみりぎじぢびぴぃイキシチニヒミリギジヂビピィ', 'i'],
    ['うくすつぬふむゆるぐずづぶぷぅゅゔウクスツヌフムユルグズヅブプゥュヴ', 'u'],
    ['えけせてねへめれげぜでべぺぇエケセテネヘメレゲゼデベペェ', 'e'],
    ['おこそとのほもよろをごぞどぼぽぉょオコソトノホモヨロヲゴゾドボポォョ', 'o'],
];
const KANA = new Map();
for (const [chars, v] of KANA_ROWS)
    for (const ch of chars)
        KANA.set(ch, v);
/** Text → syllables with vowels (Korean jamo, Japanese kana, English vowel groups) and pauses at punctuation. */
export function syllables(text, lang) {
    const out = [];
    const pause = (s) => out.push({ vowel: null, weight: 0, pause: s });
    if (lang === 'en') {
        for (const tok of text.split(/(\s+|[,.!?;:…]+)/)) {
            if (/^[,;:]+$/.test(tok)) {
                pause(0.16);
                continue;
            }
            if (/^[.!?…]+$/.test(tok)) {
                pause(0.3);
                continue;
            }
            const groups = tok.toLowerCase().match(/[aeiouy]+/g) || [];
            for (const g of groups) {
                const c = g[0];
                const v = c === 'a' ? 'a' : c === 'e' ? 'e' : c === 'i' || c === 'y' ? 'i' : c === 'o' ? 'o' : 'u';
                out.push({ vowel: v, weight: 1 });
            }
            if (/[mbp]$/i.test(tok) && out.length)
                out[out.length - 1].close = true;
        }
        return out;
    }
    for (const ch of text) {
        const code = ch.codePointAt(0);
        if (/[,，、;]/.test(ch)) {
            pause(0.16);
            continue;
        }
        if (/[.。!！?？…~〜]/.test(ch)) {
            pause(0.28);
            continue;
        }
        if (code >= 0xac00 && code <= 0xd7a3) {
            const s = code - 0xac00;
            const medial = Math.floor((s % (21 * 28)) / 28);
            const final = s % 28;
            out.push({ vowel: KO_MEDIAL[medial], weight: 1, close: KO_CLOSING_FINAL.has(final) });
            continue;
        }
        const kv = KANA.get(ch);
        if (kv) {
            out.push({ vowel: kv, weight: 1 });
            continue;
        }
        if (ch === 'ー' && out.length) {
            out[out.length - 1].weight += 1;
            continue;
        }
        if ('んンっッ'.includes(ch)) {
            out.push({ vowel: null, weight: 0.6, close: true });
            continue;
        }
        if (code >= 0x4e00 && code <= 0x9fff) {
            out.push({ vowel: 'a', weight: 1 }, { vowel: 'i', weight: 0.8 });
            continue;
        }
    }
    return out;
}
/** Text-driven mouth (no audio): syllables spread over the line's duration. Deterministic. */
export function mouthFromText(text, lang, seconds, fps) {
    const frames = Math.max(1, Math.ceil(seconds * fps));
    const sy = syllables(text, lang);
    const pauses = sy.reduce((s, x) => s + (x.pause || 0), 0);
    const voicedW = sy.reduce((s, x) => s + x.weight, 0) || 1;
    const voicedT = Math.max(0.2, seconds - Math.min(pauses, seconds * 0.4));
    const per = voicedT / voicedW;
    const track = emptyTrack(frames);
    const target = new Float32Array(frames);
    let t = 0, k = 0;
    for (const s of sy) {
        if (s.pause) {
            t += Math.min(s.pause, seconds * 0.4 * (s.pause / Math.max(pauses, 1e-6)));
            continue;
        }
        const d = per * s.weight;
        const f0 = Math.floor(t * fps), f1 = Math.min(frames, Math.ceil((t + d) * fps));
        const jitter = 0.85 + 0.15 * Math.abs(Math.sin(++k * 12.9898)); // fixed, not random
        for (let f = f0; f < f1; f++) {
            const ph = (f / fps - t) / d; // 0..1 through the syllable
            let env = Math.sin(Math.PI * Math.min(1, Math.max(0, ph)));
            if (s.close && ph > 0.7)
                env *= 0.3;
            const amp = s.vowel ? VOWEL_OPEN[s.vowel] * jitter : 0.15;
            if (env * amp > target[f]) {
                target[f] = env * amp;
                track.vowel[f] = s.vowel;
                track.form[f] = s.vowel ? VOWEL_FORM[s.vowel] : 0;
            }
        }
        t += d;
    }
    track.open = attackRelease(target, fps, 0.03, 0.07);
    return track;
}
/** Rough speaking time for a line without audio. */
export function estimateSeconds(text, lang) {
    const sy = syllables(text, lang);
    const voiced = sy.reduce((s, x) => s + x.weight, 0);
    const pauses = sy.reduce((s, x) => s + (x.pause || 0), 0);
    const rate = lang === 'ko' ? 6.2 : lang === 'ja' ? 7.5 : 4.2; // syllables per second
    return Math.max(0.8, voiced / rate + pauses);
}
/** Copy `src` into `dst` starting at frame `at` (max-combine so overlapping lines never cancel). */
export function place(dst, src, at, gain = 1) {
    for (let i = 0; i < src.open.length; i++) {
        const j = at + i;
        if (j < 0 || j >= dst.open.length)
            continue;
        const v = Math.min(1, src.open[i] * gain);
        if (v >= dst.open[j]) {
            dst.open[j] = v;
            dst.form[j] = src.form[i];
            dst.vowel[j] = src.vowel[i];
        }
    }
}

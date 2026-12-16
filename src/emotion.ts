// Rule-based emotion tagging for KR / JP / EN lines. Deterministic: same text, same answer.
// The MCP caller's own judgement (line.emotion) always wins; this is only the default.

export const EMOTIONS = ['neutral', 'happy', 'sad', 'angry', 'surprised', 'embarrassed', 'thinking'] as const;
export type Emotion = typeof EMOTIONS[number];
export type Lang = 'ko' | 'ja' | 'en';

type Lex = Partial<Record<Exclude<Emotion, 'neutral'>, string[]>>;

// Substring cues (lower-cased). Korean entries are stems so conjugations still match.
const LEX: Record<Lang, Lex> = {
  ko: {
    happy: ['좋아', '좋다', '좋은', '좋네', '기뻐', '기쁘', '행복', '신나', '신난', '최고', '재밌', '재미있', '고마워', '고맙', '감사', '사랑', '축하', '반가', '반갑', '다행', '멋지', '멋있', '예쁘', '귀엽', '귀여', '안녕', '야호', '완벽', '성공', '즐거', '웃겨', '웃기'],
    sad: ['슬프', '슬퍼', '슬픈', '우울', '눈물', '울고', '울어', '아쉽', '아쉬워', '힘들', '외로', '외롭', '미안', '죄송', '그리워', '그립', '보고 싶', '보고싶', '실망', '속상', '서운', '안타깝', '흑흑', '혼자 남'],
    angry: ['화나', '화가', '화났', '짜증', '열받', '싫어', '미워', '최악', '그만해', '빡치', '어이없', '용서', '뭐하는', '시끄러', '답답'],
    surprised: ['깜짝', '놀라', '놀랐', '헐', '대박', '설마', '어머', '세상에', '우와', '와우', '엥', '진짜?', '정말?', '말도 안', '어떻게 이런', '갑자기'],
    embarrassed: ['부끄', '창피', '쑥스', '민망', '어색', '부끄러', '얼굴이 빨개'],
    thinking: ['음…', '음...', '흠', '글쎄', '생각해', '고민', '아마', '혹시', '어쩌면', '어떻게 하면', '궁금', '그런가'],
  },
  ja: {
    happy: ['嬉し', 'うれし', '楽し', 'たのし', '好き', '最高', 'やった', 'ありがとう', '幸せ', 'しあわせ', 'わーい', 'よかった', '良かった', '素敵', 'すてき', 'かわいい', '可愛い', '面白', 'おもしろ', 'こんにちは', 'おはよう', 'やっほー', '完璧'],
    sad: ['悲し', 'かなし', '寂し', 'さびし', 'さみし', '泣', '辛い', 'つらい', 'ごめん', '残念', '切ない', '落ち込', 'しょんぼり', '会いたい'],
    angry: ['怒', 'ムカ', 'むか', '腹が立', '腹立', '許さ', 'うるさい', '嫌い', 'いい加減', 'ふざけ', '最悪', 'イライラ'],
    surprised: ['えっ', 'えぇ', 'ええっ', 'まさか', 'びっくり', '驚', 'うそ', '嘘', 'なんと', 'マジ', 'まじで', '本当に?', '本当に？', 'ほんとに'],
    embarrassed: ['恥ずかし', 'はずかし', '照れ', 'てれ'],
    thinking: ['うーん', 'えっと', '考え', 'どうしよう', 'たぶん', '多分', 'かもしれ', 'なるほど', 'かな'],
  },
  en: {
    happy: ['happy', 'glad', 'love', 'great', 'awesome', 'yay', 'fun', 'thanks', 'thank you', 'nice', 'wonderful', 'excited', 'amazing', 'hello', 'hi', 'welcome', 'perfect', 'cool', 'congrat'],
    sad: ['sad', 'sorry', 'miss you', 'cry', 'unfortunately', 'lonely', 'tears', 'disappoint', 'upset', 'heartbroken', 'alone'],
    angry: ['angry', 'mad', 'hate', 'annoying', 'furious', 'stop it', 'unacceptable', 'ugh', 'shut up', 'ridiculous'],
    surprised: ['wow', 'whoa', 'no way', 'really?', 'seriously', 'omg', 'oh my', 'surprise', 'unbelievable', 'what?!', 'wait,'],
    embarrassed: ['embarrass', 'blush', 'awkward', 'shy'],
    thinking: ['hmm', 'maybe', 'i wonder', 'let me think', 'perhaps', 'i guess', 'not sure'],
  },
};

// Laughter, crying and emoji work across languages.
const MARKS: { re: RegExp; emotion: Exclude<Emotion, 'neutral'>; w: number }[] = [
  { re: /ㅋㅋ|ㅎㅎ|www|笑|\blol\b|\bhaha|하하|후후|ふふ|😀|😄|😆|😊|🥰|😍|😂|🤣|🎉|✨|♪|♡|❤/u, emotion: 'happy', w: 1.5 },
  { re: /ㅠ|ㅜ|T_T|TT|😢|😭|🥺|💧/u, emotion: 'sad', w: 1.5 },
  { re: /😠|😡|💢|🤬/u, emotion: 'angry', w: 2 },
  { re: /😮|😲|😱|🤯|‼|⁉/u, emotion: 'surprised', w: 1.5 },
  { re: /😳|☺|\/\/\//u, emotion: 'embarrassed', w: 1.5 },
  { re: /🤔/u, emotion: 'thinking', w: 1.5 },
];

const NEG: Record<Lang, RegExp> = {
  // "안 좋아", "좋지 않아", "좋지 못해", "별로"
  ko: /(안\s*|못\s*|별로\s*)$/,
  ja: /^(く?ない|じゃない|ではない|くなかった)/,
  en: /\b(not|never|no|n't)\s+(\w+\s+)?$/,
};
const NEG_AFTER_KO = /^[가-힣]{0,2}지\s*(않|못|마)/;

export function detectLang(text: string): Lang {
  const hangul = (text.match(/[가-힣ㄱ-ㆎ]/g) || []).length;
  const kana = (text.match(/[぀-ヿ]/g) || []).length;
  const han = (text.match(/[一-鿿]/g) || []).length;
  if (hangul > 0 && hangul >= kana) return 'ko';
  if (kana > 0 || han > 0) return 'ja';
  return 'en';
}

export interface EmotionResult {
  emotion: Emotion;
  intensity: number;      // 0..1
  lang: Lang;
  source: 'caller' | 'lexicon' | 'punctuation' | 'default';
  reasons: string[];
  scores: Partial<Record<Emotion, number>>;
}

/** Emotion for one line. `override` (the caller's choice) always wins. */
export function analyzeEmotion(text: string, opts: { lang?: Lang | 'auto'; override?: Emotion; intensity?: number } = {}): EmotionResult {
  const lang: Lang = opts.lang && opts.lang !== 'auto' ? opts.lang : detectLang(text);
  if (opts.override) {
    return { emotion: opts.override, intensity: opts.intensity ?? 0.8, lang, source: 'caller', reasons: ['caller override'], scores: { [opts.override]: 1 } };
  }
  const lower = text.toLowerCase();
  const scores: Partial<Record<Emotion, number>> = {};
  const reasons: string[] = [];
  const add = (e: Emotion, w: number, why: string) => { scores[e] = (scores[e] || 0) + w; reasons.push(`${why} → ${e}`); };

  // 1) lexicon (with simple negation: a negated happy cue counts as sad)
  for (const [emo, words] of Object.entries(LEX[lang]) as [Exclude<Emotion, 'neutral'>, string[]][]) {
    for (const w of words) {
      // English needs word boundaries ("mad" must not match "made"); CJK has no spaces to lean on
      const re = lang === 'en'
        ? new RegExp(`\\b${escapeRe(w.trim())}${w.trim().length <= 4 ? '\\b' : ''}`, 'g')
        : new RegExp(escapeRe(w), 'g');
      for (const mm of lower.matchAll(re)) {
        const i = mm.index!;
        const before = lower.slice(Math.max(0, i - 12), i);
        const after = lower.slice(i + w.length, i + w.length + 8);
        const negated = NEG[lang].test(lang === 'ja' ? after : before) || (lang === 'ko' && NEG_AFTER_KO.test(after));
        if (negated && emo === 'happy') add('sad', 0.8, `negated "${w}"`);
        else if (!negated) add(emo, 1, `"${w}"`);
      }
    }
  }
  for (const m of MARKS) if (m.re.test(text)) add(m.emotion, m.w, `mark ${m.re.source.slice(0, 12)}…`);
  const lexical = Object.keys(scores).length > 0;

  // 2) punctuation: only decides when the words did not, and nudges otherwise
  const p = punctuation(text);
  if (p) {
    if (lexical) { scores[p.emotion] = (scores[p.emotion] || 0) + p.weight * 0.4; reasons.push(`punctuation ${p.why} (+)`); }
    else add(p.emotion, p.weight, `punctuation ${p.why}`);
  }

  let best: Emotion = 'neutral', bestScore = 0;
  for (const e of EMOTIONS) {
    const s = scores[e] || 0;
    if (s > bestScore) { best = e; bestScore = s; }
  }
  const bangs = (text.match(/[!！]/g) || []).length;
  const intensity = best === 'neutral' ? 0.3 : Math.min(1, 0.45 + 0.15 * bestScore + 0.08 * bangs);
  const source = best === 'neutral' ? 'default' : lexical ? 'lexicon' : 'punctuation';
  return { emotion: best, intensity: +intensity.toFixed(2), lang, source, reasons, scores };
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function punctuation(text: string): { emotion: Emotion; weight: number; why: string } | null {
  const t = text.trim();
  if (/[?？][!！]|[!！][?？]|‼|⁉/.test(t)) return { emotion: 'surprised', weight: 1.2, why: '?!' };
  if (/[!！]{1,}\s*$/.test(t) || (t.match(/[!！]/g) || []).length >= 2) return { emotion: 'happy', weight: 0.8, why: '!' };
  if (/(\.\.\.|…|‥)\s*$/.test(t)) return { emotion: 'sad', weight: 0.5, why: '…' };
  if (/[?？]\s*$/.test(t)) return { emotion: 'thinking', weight: 0.6, why: '?' };
  return null;
}

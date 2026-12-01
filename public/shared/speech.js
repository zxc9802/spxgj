/**
 * 口播时长估算（前端和后端共用同一份代码）
 *
 * 前端按字数估算，后端实测配音后再用同一规则计算 H3 的画面时长。
 */

export const LANGS = {
  zh: { tag: 'Chinese', name: '普通话', unit: 'char', rate: 4.3 },
  yue: { tag: 'Cantonese', name: '粤语', unit: 'char', rate: 4.6 },
  en: { tag: 'English', name: 'English', unit: 'word', rate: 2.6 },
  ms: { tag: 'Malay', name: 'Bahasa Melayu', unit: 'word', rate: 2.3 },
};

export const DUR_MIN = 4;
export const DUR_MAX = 30;
export const H3_AUDIO_MIN = 2;
export const H3_AUDIO_MAX = 15.08;
/** 手动画面比预估配音多出这么多秒时提醒用户 */
export const SPARE_WARN = 1.5;

const PUNCT = /[\s，。！？、,.!?;；:："“”'‘’（）()…—\-]/g;

export const langOf = (lang) => LANGS[lang] || LANGS.zh;

export function normalizeSpeechSpeed(value) {
  const speed = Number(value);
  return Number.isFinite(speed) ? Math.min(15, Math.max(10, Math.round(speed * 10))) / 10 : 1;
}

/** 文案的字数（中文、粤语按字，英文、马来文按词），不算标点 */
export function countUnits(script, lang = 'zh') {
  const s = String(script || '').trim();
  if (!s) return 0;
  return langOf(lang).unit === 'word' ? s.split(/\s+/).filter(Boolean).length : [...s.replace(PUNCT, '')].length;
}

/** 估算口播时长（秒）；rate 是这个声音的实测语速，没有就用默认语速 */
export function estimateSpeechSeconds(script, lang = 'zh', rate) {
  const n = countUnits(script, lang);
  if (!n) return 0;
  return n / (rate > 0 ? rate : langOf(lang).rate);
}

export function durationFor(sec) {
  if (!sec) return DUR_MIN;
  const buffer = Math.max(1.5, sec * 0.08);
  return Math.min(DUR_MAX, Math.max(DUR_MIN, Math.ceil(sec + buffer)));
}

export function suggestDuration(script, lang, rate, speed = 1) {
  return durationFor(estimateSpeechSeconds(script, lang, rate) / speed);
}

/**
 * 口播时长估算（前端和后端共用同一份代码）
 *
 * 时长 = 字数 ÷ 语速 + 留白。H3 只接受整数秒，所以四舍五入时宁短勿长，
 * 但至少留 MIN_PAD 秒，避免台词说不完。多出来的零头靠提示词让模型放慢、停顿、说完闭嘴。
 */

export const LANGS = {
  zh: { tag: 'Chinese', name: '普通话', unit: 'char', rate: 4.3 },
  yue: { tag: 'Cantonese', name: '粤语', unit: 'char', rate: 4.6 },
  en: { tag: 'English', name: 'English', unit: 'word', rate: 2.6 },
  ms: { tag: 'Malay', name: 'Bahasa Melayu', unit: 'word', rate: 2.3 },
};

export const SPEECH_PAD = 0.5; // 目标留白（秒）
export const MIN_PAD = 0.2; // 最少留白（秒）
export const DUR_MIN = 4;
export const DUR_MAX = 30;
/** 手动时长比文案多出这么多秒时提醒用户 */
export const SPARE_WARN = 1.5;

const PUNCT = /[\s，。！？、,.!?;；:："“”'‘’（）()…—\-]/g;

export const langOf = (lang) => LANGS[lang] || LANGS.zh;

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
  let d = Math.round(sec + SPEECH_PAD);
  if (d < sec + MIN_PAD) d = Math.ceil(sec + MIN_PAD);
  return Math.min(DUR_MAX, Math.max(DUR_MIN, d));
}

export function suggestDuration(script, lang, rate) {
  return durationFor(estimateSpeechSeconds(script, lang, rate));
}

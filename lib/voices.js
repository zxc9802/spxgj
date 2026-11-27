import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';

/**
 * 按声音记录实测语速
 * key：克隆音色文件内容的 SHA-256 前 16 位；没有上传声音时用 'default'（H3 默认音色）
 * 每个声音按语言分开记，取最近几次的中位数
 */
const FILE = path.join(config.dataDir, 'voices.json');
const KEEP = 8; // 每个声音每种语言最多保留的样本数
const USE = 5; // 取最近几次的中位数

let voices = {};
try {
  voices = JSON.parse(fs.readFileSync(FILE, 'utf8'));
} catch {
  voices = {};
}

function save() {
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(voices, null, 1));
  fs.renameSync(FILE + '.tmp', FILE);
}

export function voiceKeyOfFile(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16);
}

const median = (arr) => {
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** 某个声音在某种语言下的实测语速（字/秒 或 词/秒），没有记录返回 null */
export function voiceRate(key, lang) {
  const v = voices[key]?.langs?.[lang];
  if (!v?.samples?.length) return null;
  return { rate: v.rate, samples: v.samples.length };
}

/** 记一次实测：同一个任务重新识别时覆盖它自己的旧样本 */
export function recordVoiceRate({ key, lang, rate, jobId, name }) {
  if (!key || !lang || !Number.isFinite(rate) || rate <= 0) return;
  const v = (voices[key] ||= { name: name || '', langs: {} });
  if (name) v.name = name;
  const L = (v.langs[lang] ||= { samples: [], rate: 0 });
  L.samples = L.samples.filter((s) => s.jobId !== jobId);
  L.samples.push({ rate: +rate.toFixed(3), jobId, at: Date.now() });
  L.samples = L.samples.slice(-KEEP);
  L.rate = +median(L.samples.slice(-USE).map((s) => s.rate)).toFixed(3);
  save();
}

/** 给前端：{ key: { lang: { rate, samples } } } */
export function publicVoices() {
  const out = {};
  for (const [k, v] of Object.entries(voices)) {
    out[k] = {};
    for (const [lang, L] of Object.entries(v.langs || {})) {
      if (L.samples?.length) out[k][lang] = { rate: L.rate, samples: L.samples.length };
    }
  }
  return out;
}

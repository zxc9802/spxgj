/**
 * 成片校对：把逐字听写的结果和文案对齐
 *
 * - 找出文案以外多说的话：结尾多出的自动剪掉，开头 / 中间插进来的在编辑器标红、一键剪掉
 * - 字幕按实际听写的词和时间生成
 * - 顺便量出这个声音的真实语速，下次估时长用
 */
import { langOf, countUnits } from '../public/shared/speech.js';

/* ------------------------------------------------------------------ */
/* 切成可比较的最小单位                                                  */
/* ------------------------------------------------------------------ */

// 数字（阿拉伯数字和中文数字）整段合成一个单位，避免「200」和「两百」对不上
const NUM_ZH = /[0-9０-９零〇一二两三四五六七八九十百千万亿]/;
const NUM_JOIN = /[点.%％]/;
const NUM_WORDS = new Set(
  (
    'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion percent ' +
    'kosong satu dua tiga empat lima enam tujuh lapan sembilan sepuluh sebelas belas puluh ratus seratus ribu seribu juta peratus'
  ).split(' ')
);

/**
 * 返回 [{ key, s, e }]：key 用来比较，s/e 是在原文里的位置
 */
export function tokenize(text, lang = 'zh') {
  const str = String(text || '');
  const out = [];
  if (langOf(lang).unit === 'word') {
    const re = /[\p{L}\p{N}][\p{L}\p{N}'’\-]*/gu;
    let m;
    while ((m = re.exec(str))) {
      const w = m[0].toLowerCase().replace(/['’\-]/g, '');
      const isNum = /^\d[\d.,%]*$/.test(w) || NUM_WORDS.has(w);
      const prev = out[out.length - 1];
      // 连续的数字词合成一个
      if (isNum && prev?.key === '#' && /^[\s\-]*$/.test(str.slice(prev.e, m.index))) {
        prev.e = m.index + m[0].length;
        continue;
      }
      out.push({ key: isNum ? '#' : w, s: m.index, e: m.index + m[0].length });
    }
    return out;
  }
  // 中文 / 粤语：每个字一个单位；数字串、英文单词各算一个
  let i = 0;
  while (i < str.length) {
    const cp = str.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    const w = ch.length;
    const last = out[out.length - 1];
    if (NUM_ZH.test(ch)) {
      if (last?.num && last.e === i) last.e = i + w;
      else out.push({ key: '#', s: i, e: i + w, num: true });
    } else if (NUM_JOIN.test(ch) && last?.num && last.e === i && NUM_ZH.test(str[i + 1] || '')) {
      last.e = i + w;
    } else if (/[A-Za-z]/.test(ch)) {
      let j = i;
      while (j < str.length && /[A-Za-z']/.test(str[j])) j++;
      out.push({ key: str.slice(i, j).toLowerCase().replace(/'/g, ''), s: i, e: j });
      i = j;
      continue;
    } else if (/[\p{L}\p{N}]/u.test(ch)) {
      out.push({ key: ch, s: i, e: i + w });
    }
    i += w;
  }
  for (const t of out) delete t.num;
  return out;
}

/* ------------------------------------------------------------------ */
/* 对齐（编辑距离）                                                      */
/* ------------------------------------------------------------------ */

/**
 * 返回操作序列：M 一致、S 听起来不一样（说了但字不同）、D 文案里有但没听到、I 文案外多说的
 * [{ op, a?, b? }]，a 是文案单位下标，b 是听写单位下标
 */
// 仿射空位罚分：连续多说一段话只算「开口一次」，避免一句插话被拆成好几段
const GAP_OPEN = 1;
const GAP_EXT = 0.5;

export function align(A, B) {
  const n = A.length;
  const m = B.length;
  const W = m + 1;
  const size = (n + 1) * W;
  const INF = 1e9;
  // M：以一致 / 替换结尾；X：以多说（听写多出一个单位）结尾；Y：以没说（文案少一个单位）结尾
  const M = new Float32Array(size).fill(INF);
  const X = new Float32Array(size).fill(INF);
  const Y = new Float32Array(size).fill(INF);
  M[0] = 0;
  for (let j = 1; j <= m; j++) X[j] = GAP_OPEN + (j - 1) * GAP_EXT;
  for (let i = 1; i <= n; i++) Y[i * W] = GAP_OPEN + (i - 1) * GAP_EXT;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const k = i * W + j;
      const d = (i - 1) * W + j - 1;
      const l = i * W + j - 1;
      const u = (i - 1) * W + j;
      M[k] = Math.min(M[d], X[d], Y[d]) + (A[i - 1] === B[j - 1] ? 0 : 1);
      X[k] = Math.min(M[l] + GAP_OPEN, X[l] + GAP_EXT, Y[l] + GAP_OPEN);
      Y[k] = Math.min(M[u] + GAP_OPEN, Y[u] + GAP_EXT, X[u] + GAP_OPEN);
    }
  }
  const at = (T, i, j) => T[i * W + j];
  const eq = (a, b) => Math.abs(a - b) < 1e-4;

  // 从后往前回溯；终点同分时优先「多说」，这样结尾重复的话会被当成结尾多出的部分
  const ops = [];
  let i = n;
  let j = m;
  let s = 'X';
  {
    const x = at(X, n, m);
    const mm = at(M, n, m);
    const y = at(Y, n, m);
    const best = Math.min(x, mm, y);
    s = eq(x, best) ? 'X' : eq(mm, best) ? 'M' : 'Y';
  }
  while (i > 0 || j > 0) {
    if (s === 'M') {
      const c = A[i - 1] === B[j - 1] ? 0 : 1;
      const cur = at(M, i, j) - c;
      ops.push({ op: c ? 'S' : 'M', a: i - 1, b: j - 1 });
      i--;
      j--;
      s = eq(at(M, i, j), cur) ? 'M' : eq(at(X, i, j), cur) ? 'X' : 'Y';
    } else if (s === 'X') {
      const cur = at(X, i, j);
      ops.push({ op: 'I', b: j - 1 });
      j--;
      s = eq(at(X, i, j) + GAP_EXT, cur) ? 'X' : eq(at(M, i, j) + GAP_OPEN, cur) ? 'M' : 'Y';
    } else {
      const cur = at(Y, i, j);
      ops.push({ op: 'D', a: i - 1 });
      i--;
      s = eq(at(Y, i, j) + GAP_EXT, cur) ? 'Y' : eq(at(M, i, j) + GAP_OPEN, cur) ? 'M' : 'X';
    }
    // 回到起点所在的边时只能走空位
    if (i === 0 && j > 0) s = 'X';
    else if (j === 0 && i > 0) s = 'Y';
  }
  return ops.reverse();
}

/* ------------------------------------------------------------------ */
/* 把文案切成字幕行                                                      */
/* ------------------------------------------------------------------ */

const HARD_BREAK_ZH = /[，。！？；：,!?;:\n\r…]/;
const SOFT_ZH = /[、\s“”"‘’《》「」『』（）()—·]/;
// 断句偏好：在这些字后面断，或在那些字前面断
const BREAK_AFTER = /[的了着地得呢吧啊吗]/;
const BREAK_BEFORE = /[把被让给和与就是在都也还又而但并跟从向对]/;
const LINE_MAX = { char: 14, word: 8 };

/** 去掉标点（中文字幕不带标点；英文保留词内的撇号和连字符） */
export function lineText(raw, lang) {
  const s = String(raw || '');
  if (langOf(lang).unit === 'word') {
    return s
      .replace(/[“”"‘(),.!?;:…—]+/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[\s'’\-]+|[\s'’\-]+$/g, '')
      .trim();
  }
  return s
    .replace(/[，。！？；：,!?;:…“”"‘’《》「」『』（）()—]+/g, ' ')
    .replace(/[、·]/g, ' ')
    .replace(/(?<![0-9])\.(?![0-9])/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 按标点切成短句，太长的再按长度均分（尽量在虚词后面断开），太短的并到下一句 */
export function splitLines(script, lang = 'zh') {
  const str = String(script || '');
  const wordLang = langOf(lang).unit === 'word';
  const max = wordLang ? LINE_MAX.word : LINE_MAX.char;
  const toks = tokenize(str, lang);
  if (!toks.length) return [];

  // 1) 硬断点：两个单位之间出现句读标点
  const clauses = [];
  let cur = [];
  for (let k = 0; k < toks.length; k++) {
    if (cur.length) {
      const gap = str.slice(toks[k - 1].e, toks[k].s);
      const hard = wordLang ? /[,.!?;:…\n]/.test(gap) : HARD_BREAK_ZH.test(gap) || /(?<![0-9])\.(?![0-9])/.test(gap);
      if (hard) {
        clauses.push(cur);
        cur = [];
      }
    }
    cur.push(k);
  }
  if (cur.length) clauses.push(cur);

  // 2) 太长的子句按长度均分
  const weight = (k) => (wordLang ? 1 : toks[k].key === '#' || /^[a-z]/.test(toks[k].key) ? Math.min(3, Math.max(1, Math.ceil((toks[k].e - toks[k].s) / 2))) : 1);
  const pieces = [];
  for (const c of clauses) {
    const total = c.reduce((s, k) => s + weight(k), 0);
    if (total <= max) {
      pieces.push(c);
      continue;
    }
    const parts = Math.ceil(total / max);
    let rest = c.slice();
    for (let p = parts; p > 1; p--) {
      const restTotal = rest.reduce((s, k) => s + weight(k), 0);
      const target = restTotal / p;
      // 候选断点：第 x 个单位之后
      let acc = 0;
      let best = -1;
      let bestScore = Infinity;
      for (let x = 0; x < rest.length - 1; x++) {
        acc += weight(rest[x]);
        if (acc > max) break;
        const dist = Math.abs(acc - target);
        if (dist > 3.5) continue;
        const gap = str.slice(toks[rest[x]].e, toks[rest[x + 1]].s);
        const here = str.slice(toks[rest[x]].s, toks[rest[x]].e);
        const next = str.slice(toks[rest[x + 1]].s, toks[rest[x + 1]].e);
        const nice = SOFT_ZH.test(gap) ? -2 : wordLang ? 0 : BREAK_BEFORE.test(next) ? -1.5 : BREAK_AFTER.test(here) ? -1 : 0;
        const score = dist + nice;
        if (score < bestScore) {
          bestScore = score;
          best = x;
        }
      }
      if (best < 0) {
        // 找不到合适位置就按长度硬切
        acc = 0;
        for (let x = 0; x < rest.length - 1; x++) {
          acc += weight(rest[x]);
          if (acc >= target) {
            best = x;
            break;
          }
        }
        if (best < 0) best = rest.length - 2;
      }
      pieces.push(rest.slice(0, best + 1));
      rest = rest.slice(best + 1);
    }
    pieces.push(rest);
  }

  // 3) 只有 1~2 个字的短句并到相邻的句子里
  const size = (p) => p.reduce((s, k) => s + weight(k), 0);
  const merged = [];
  for (let p = 0; p < pieces.length; p++) {
    const pc = pieces[p];
    const next = pieces[p + 1];
    if (size(pc) <= 2 && next && size(pc) + size(next) <= max) {
      pieces[p + 1] = [...pc, ...next];
      continue;
    }
    const prev = merged[merged.length - 1];
    if (size(pc) <= 2 && !next && prev && size(prev) + size(pc) <= max) {
      merged[merged.length - 1] = [...prev, ...pc];
      continue;
    }
    merged.push(pc);
  }

  return merged
    .map((p) => {
      const s = toks[p[0]].s;
      const e = toks[p[p.length - 1]].e;
      return { s, e, text: lineText(str.slice(s, e), lang) };
    })
    .filter((l) => l.text);
}

/* ------------------------------------------------------------------ */
/* 校对主流程                                                            */
/* ------------------------------------------------------------------ */

const r2 = (x) => Math.round(x * 100) / 100;

/** 先按句读和停顿分组，再拆较长的句子。断点与听写词的边界对齐。 */
export function captionsFromSpeech(words, lang) {
  const groups = [];
  let group = [];
  for (const word of words) {
    const prev = group.at(-1);
    if (prev && (word.start - prev.end >= 0.35 || /[，、。！？；：,.!?;:…][”’」』"')）]*$/.test(prev.text))) {
      groups.push(group);
      group = [];
    }
    group.push(word);
  }
  if (group.length) groups.push(group);

  const wordLang = langOf(lang).unit === 'word';
  return groups.flatMap((entries) => {
    let text = '';
    const offsets = entries.map((word) => {
      if (text && (wordLang || (/[a-z\d]$/i.test(text) && /^[a-z\d]/i.test(word.text)))) text += ' ';
      const offset = text.length;
      text += word.text;
      return offset;
    });
    let next = 0;
    return splitLines(text, lang).flatMap((line) => {
      const first = next;
      while (next < entries.length && offsets[next] < line.e) next++;
      if (first === next) return [];
      return [{
        start: entries[first].start,
        end: entries[next - 1].end,
        text: lineText(text.slice(offsets[first], offsets[next]), lang),
      }];
    });
  });
}

/** 听写结果 → 带时间的单位（同一句里按单位均分时间） */
function timedTranscript(segments, lang) {
  const units = [];
  segments.forEach((seg, si) => {
    const toks = tokenize(seg.text, lang);
    const k = toks.length;
    if (!k) return;
    const span = Math.max(0.05, seg.end - seg.start);
    toks.forEach((t, i) => {
      units.push({
        key: t.key,
        text: seg.text.slice(t.s, t.e),
        seg: si,
        t0: seg.start + (span * i) / k,
        t1: seg.start + (span * (i + 1)) / k,
      });
    });
  });
  return units;
}

const joinText = (parts, lang) => (langOf(lang).unit === 'word' ? parts.join(' ') : parts.join(''));

/**
 * script, lang, segments: [{start,end,text}], duration（原片时长）
 * 返回 { check, autoCutIds }
 */
export function checkScript({ script, lang = 'zh', segments, duration }) {
  const str = String(script || '');
  const S = tokenize(str, lang);
  const T = timedTranscript(segments, lang);
  const ops = align(
    S.map((u) => u.key),
    T.map((u) => u.key)
  );

  // 文案单位的状态和时间
  const st = S.map(() => ({ state: 'miss', t0: null, t1: null, heard: '' }));
  for (const o of ops) {
    if (o.op === 'M' || o.op === 'S') {
      Object.assign(st[o.a], { state: o.op === 'M' ? 'ok' : 'alt', t0: T[o.b].t0, t1: T[o.b].t1, heard: T[o.b].text });
    }
  }
  const matched = st.filter((x) => x.state === 'ok').length;
  const spoken = st.filter((x) => x.state !== 'miss').length;
  const total = S.length || 1;
  const matchRatio = matched / total;
  const coverage = spoken / total;

  const spokenIdx = st.map((x, i) => (x.state !== 'miss' ? i : -1)).filter((i) => i >= 0);
  const firstSpoken = spokenIdx[0];
  const lastSpoken = spokenIdx[spokenIdx.length - 1];

  // 没听到的字：在前后听到的字之间均分时间
  for (let i = 0; i < st.length; ) {
    if (st[i].t0 !== null) {
      i++;
      continue;
    }
    let j = i;
    while (j < st.length && st[j].t0 === null) j++;
    const before = i > 0 ? st[i - 1].t1 : null;
    const after = j < st.length ? st[j].t0 : null;
    const a = before ?? Math.max(0, (after ?? 0) - 0.3 * (j - i));
    const b = after ?? Math.min(duration, (before ?? 0) + 0.3 * (j - i));
    const step = Math.max(0, b - a) / (j - i);
    for (let k = i; k < j; k++) {
      st[k].t0 = a + step * (k - i);
      st[k].t1 = a + step * (k - i + 1);
    }
    i = j;
  }

  /* ---------- 文案以外多说的话 ---------- */
  const reliable = matchRatio >= 0.5 && spokenIdx.length > 0;
  const extras = [];
  const runs = [];
  {
    let run = null;
    let lastA = -1;
    for (const o of ops) {
      if (o.op === 'I') {
        if (!run) run = { b: [], afterA: lastA };
        run.b.push(o.b);
      } else {
        if (run) runs.push(run);
        run = null;
        if (o.a !== undefined && st[o.a].state !== 'miss') lastA = o.a;
      }
    }
    if (run) runs.push(run);
  }
  if (reliable) {
    const spokenAt = (a) => st[a];
    let mid = 0;
    // 结尾：最后一个说出的文案字之后的所有多余内容合成一段
    const tailRuns = runs.filter((r) => r.afterA === lastSpoken);
    const otherRuns = runs.filter((r) => r.afterA !== lastSpoken);
    for (const r of otherRuns) {
      const where = r.afterA < 0 || r.afterA < firstSpoken ? 'head' : 'middle';
      if (r.b.length < 2) continue; // 单个字多半是听写误差或语气词
      const start = T[r.b[0]].t0;
      const end = T[r.b[r.b.length - 1]].t1;
      const text = joinText(
        r.b.map((b) => T[b].text),
        lang
      );
      let cut;
      if (where === 'head') {
        const first = spokenAt(firstSpoken).t0;
        const cutEnd = Math.max(end, Math.min((end + first) / 2, first - 0.1));
        cut = [0, cutEnd];
      } else {
        const prevEnd = spokenAt(r.afterA).t1;
        const nextA = spokenIdx.find((i) => i > r.afterA);
        const nextStart = nextA !== undefined ? spokenAt(nextA).t0 : duration;
        const cs = Math.min(start, Math.max(prevEnd + 0.05, (prevEnd + start) / 2));
        const ce = Math.max(end, Math.min(nextStart - 0.05, (end + nextStart) / 2));
        cut = [cs, ce];
      }
      r.id = where === 'head' ? 'head' : `x${++mid}`;
      extras.push({ id: r.id, where, text, start: r2(start), end: r2(end), cut: cut.map(r2) });
    }
    const tailB = tailRuns.flatMap((r) => r.b);
    if (tailB.length) {
      const start = T[tailB[0]].t0;
      const end = T[tailB[tailB.length - 1]].t1;
      const lastEnd = spokenAt(lastSpoken).t1;
      const cs = Math.max(lastEnd + 0.15, Math.min(lastEnd + 0.6, start - 0.05));
      if (cs < duration - 0.1) {
        for (const r of tailRuns) r.id = 'tail';
        extras.push({
          id: 'tail',
          where: 'tail',
          text: joinText(
            tailB.map((b) => T[b].text),
            lang
          ),
          start: r2(start),
          end: r2(end),
          cut: [r2(cs), r2(duration)],
        });
      }
    }
  }
  const extraOfB = new Map();
  for (const r of runs) if (r.id) for (const b of r.b) extraOfB.set(b, r.id);

  /* ---------- 给编辑器看的逐字对比 ---------- */
  // k: ok 一致 / alt 听起来不一样 / miss 没听到 / extra 文案外多说的
  const diff = [];
  const push = (k, text, heard) => {
    if (!text) return;
    const last = diff[diff.length - 1];
    if (last && last.k === k) {
      last.text += text;
      if (heard) last.heard = joinText([last.heard, heard].filter(Boolean), lang);
      return;
    }
    diff.push(heard ? { k, text, heard } : { k, text });
  };
  {
    // 先把短的 alt / miss 当作正常（多半是听写误差）
    const kind = st.map((x) => x.state);
    const smooth = (state, minRun) => {
      for (let i = 0; i < kind.length; ) {
        if (kind[i] !== state) {
          i++;
          continue;
        }
        let j = i;
        while (j < kind.length && kind[j] === state) j++;
        if (j - i < minRun) for (let k = i; k < j; k++) kind[k] = 'ok';
        i = j;
      }
    };
    smooth('alt', 3);
    smooth('miss', 2);

    let cursor = 0;
    const shownExtra = new Set();
    for (const o of ops) {
      if (o.op === 'I') {
        const id = extraOfB.get(o.b);
        if (id && !shownExtra.has(id)) {
          shownExtra.add(id);
          const ex = extras.find((e) => e.id === id);
          diff.push({ k: 'extra', id, text: ex.text });
        }
        continue;
      }
      const u = S[o.a];
      push('ok', str.slice(cursor, u.s));
      const k = kind[o.a];
      push(k, str.slice(u.s, u.e), k === 'alt' ? st[o.a].heard : '');
      cursor = u.e;
    }
    push('ok', str.slice(cursor));
  }

  /* ---------- 语速 ---------- */
  let rate = null;
  if (reliable && coverage >= 0.9 && matchRatio >= 0.7) {
    const midExtra = extras.filter((e) => e.where === 'middle').reduce((s, e) => s + (e.end - e.start), 0);
    const span = st[lastSpoken].t1 - st[firstSpoken].t0 - midExtra;
    if (span > 1.5) {
      const r = (countUnits(str, lang) * coverage) / span;
      const def = langOf(lang).rate;
      if (r > def * 0.5 && r < def * 1.8) rate = +r.toFixed(3);
    }
  }

  const missRuns = diff.filter((d) => d.k === 'miss').length;
  const check = {
    status: !reliable ? 'mismatch' : extras.length ? 'extras' : 'ok',
    matchRatio: +matchRatio.toFixed(3),
    coverage: +coverage.toFixed(3),
    missRuns,
    speech: spokenIdx.length ? { start: r2(st[firstSpoken].t0), end: r2(st[lastSpoken].t1) } : null,
    extras,
    diff,
    transcript: segments.map((s) => ({ start: r2(s.start), end: r2(s.end), text: s.text })),
    rate,
    at: Date.now(),
  };
  return { check, autoCutIds: extras.filter((e) => e.where === 'tail').map((e) => e.id) };
}

/** 手动模式：字幕按字数比例摊到全片 */
export function distributeLines(lines, trans, duration, lang) {
  const w = lines.map((l) => Math.max(1, countUnits(l.text, lang)));
  const total = w.reduce((a, b) => a + b, 0);
  const a = Math.min(0.3, duration * 0.05);
  const b = Math.max(a + 0.5, duration - 0.5);
  let t = a;
  const subs = lines.map((l, i) => {
    const d = ((b - a) * w[i]) / total;
    const s = { start: t, end: t + d, text: l.text, trans: String(trans[i] || '').trim() };
    t += d;
    return s;
  });
  return tidySubtitles(subs, duration);
}

/** 保留开口时间，短停顿可延长字幕，但不能覆盖下一条。 */
export function tidySubtitles(items, duration) {
  const limit = duration || Infinity;
  const out = items
    .filter((s) => s && s.text && Number.isFinite(s.start) && Number.isFinite(s.end))
    .map((s) => ({ ...s, start: Math.max(0, s.start) }))
    .sort((a, b) => a.start - b.start);
  for (let i = 0; i < out.length; i++) {
    const s = out[i];
    const nextStart = out[i + 1]?.start ?? Infinity;
    const paddedEnd = Math.max(s.end, s.start + 0.5);
    s.end = Math.min(limit, nextStart - paddedEnd < 0.5 ? nextStart : paddedEnd);
  }
  return out
    .filter((s) => s.end - s.start >= 0.15)
    .map((s) => ({ start: r2(s.start), end: r2(s.end), text: s.text, trans: s.trans || '' }));
}

/* ------------------------------------------------------------------ */
/* 剪辑：原片时间 ↔ 剪后时间                                             */
/* ------------------------------------------------------------------ */

/** 剪掉的区间排序、合并，去掉太短的 */
export function normalizeCuts(cuts, duration) {
  const arr = (cuts || [])
    .map(([a, b]) => [Math.max(0, +a), Math.min(duration, +b)])
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b - a >= 0.05)
    .sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const c of arr) {
    const last = out[out.length - 1];
    if (last && c[0] <= last[1] + 0.02) last[1] = Math.max(last[1], c[1]);
    else out.push([...c]);
  }
  return out.map(([a, b]) => [r2(a), r2(b)]);
}

/** 保留的区间 */
export function keepsOf(cuts, duration) {
  const keeps = [];
  let t = 0;
  for (const [a, b] of normalizeCuts(cuts, duration)) {
    if (a - t >= 0.05) keeps.push([t, a]);
    t = b;
  }
  if (duration - t >= 0.05) keeps.push([t, duration]);
  return keeps.map(([a, b]) => [r2(a), r2(b)]);
}

/** 原片时间 → 剪后时间（落在剪掉的部分时贴到接缝处） */
export function toCut(t, keeps) {
  let off = 0;
  for (const [a, b] of keeps) {
    if (t < a) return off;
    if (t <= b) return off + (t - a);
    off += b - a;
  }
  return off;
}

/** 剪后时间 → 原片时间；正好在接缝上时，开始时间归后一段、结束时间归前一段 */
export function fromCut(t, keeps, bias = 'start') {
  let off = 0;
  for (let i = 0; i < keeps.length; i++) {
    const [a, b] = keeps[i];
    const len = b - a;
    const inside = bias === 'start' ? t < off + len || i === keeps.length - 1 : t <= off + len;
    if (inside) return a + Math.min(len, Math.max(0, t - off));
    off += len;
  }
  const last = keeps[keeps.length - 1];
  return last ? last[1] : t;
}

/** 剪辑变化后，把字幕时间从旧的剪后时间换算到新的剪后时间 */
export function remapSubtitles(items, oldKeeps, newKeeps) {
  return items
    .map((s) => {
      const os = fromCut(s.start, oldKeeps, 'start');
      const oe = fromCut(s.end, oldKeeps, 'end');
      return { ...s, start: r2(toCut(os, newKeeps)), end: r2(toCut(oe, newKeeps)) };
    })
    .filter((s) => s.end - s.start >= 0.15);
}

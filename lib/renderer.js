import { spawn } from 'node:child_process';
import { once } from 'node:events';
import puppeteer from 'puppeteer-core';
import { config } from './config.js';

let browserPromise = null;

export function getBrowser() {
  if (!browserPromise) {
    browserPromise = puppeteer
      .launch({
        executablePath: config.chromePath,
        headless: true,
        args: [
          '--no-sandbox',
          '--hide-scrollbars',
          '--font-render-hinting=none',
          '--force-color-profile=srgb',
          '--disable-background-timer-throttling',
          '--disable-renderer-backgrounding',
        ],
      })
      .then((b) => {
        b.on('disconnected', () => (browserPromise = null));
        return b;
      })
      .catch((e) => {
        browserPromise = null;
        throw new Error(`无法启动 Chrome（${config.chromePath}）：${e.message}`);
      });
  }
  return browserPromise;
}

export async function closeBrowser() {
  if (browserPromise) {
    const b = await browserPromise.catch(() => null);
    browserPromise = null;
    await b?.close().catch(() => {});
  }
}

const baseUrl = () => `http://127.0.0.1:${config.port}`;

/** 只允许访问本服务和 data: 资源 */
async function lockdown(page) {
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const u = req.url();
    if (u.startsWith(baseUrl()) || u.startsWith('data:') || u.startsWith('blob:') || u === 'about:blank') req.continue();
    else req.abort();
  });
}

// 重渲染任务串行执行，避免同时占满 CPU
let chain = Promise.resolve();
export function serial(fn) {
  const p = chain.then(fn, fn);
  chain = p.catch(() => {});
  return p;
}

/**
 * 渲染花字透明 PNG
 * layers: [{ file, spec }]  spec 同 render.html 的 __setLayer 参数
 */
export async function renderOverlayPNGs({ width, height, layers }) {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    await lockdown(page);
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    await page.goto(`${baseUrl()}/render.html`, { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction('window.__rendererReady === true', { timeout: 30000 });
    for (const l of layers) {
      await page.evaluate((spec) => window.__setLayer(spec), l.spec);
      await page.screenshot({ path: l.file, omitBackground: true, type: 'png' });
    }
  } finally {
    await page.close().catch(() => {});
  }
}

async function openMotionPage(id, { width, height }) {
  const browser = await getBrowser();
  const page = await browser.newPage();
  await lockdown(page);
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  await page.goto(`${baseUrl()}/motion-page/${id}?render=1`, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction('typeof window.__seek === "function"', { timeout: 20000 });
  await page.evaluate(() => window.__ready);
  return page;
}

/**
 * 排版自检（在页面内一次性按 0.1 秒采样）：
 * - overflow：可见文字超出画布
 * - reveal  ：正文段落没有逐段出现（几乎同时出现）
 */
export async function checkMotionLayout(id, { width, height, duration }) {
  const page = await openMotionPage(id, { width, height });
  try {
    const r = await page.evaluate(
      (W, H, D) => {
        const blocks = [...document.body.querySelectorAll('*')].filter((el) => {
          const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
          if (!own) return false;
          const d = getComputedStyle(el).display;
          return d !== 'inline' && d !== 'contents' && d !== 'none';
        });
        const eff = (el) => {
          let op = 1;
          for (let e = el; e && e !== document.documentElement; e = e.parentElement) {
            const cs = getComputedStyle(e);
            if (cs.display === 'none' || cs.visibility === 'hidden') return 0;
            op *= parseFloat(cs.opacity || '1');
          }
          return op;
        };
        const firstSeen = new Map();
        const overflow = new Map();
        const overlaps = new Map();
        for (let t = 0; t <= D + 1e-6; t += 0.1) {
          window.__seek(Math.min(t, D - 0.01));
          const vis = [];
          for (const el of blocks) {
            const op = eff(el);
            if (op >= 0.5 && !firstSeen.has(el)) firstSeen.set(el, +t.toFixed(2));
            if (op < 0.35) continue;
            const rc = el.getBoundingClientRect();
            if (!rc.width || !rc.height) continue;
            vis.push({ el, rc });
            if ((rc.bottom > H - 8 || rc.right > W + 2 || rc.left < -2 || rc.top < -2) && !overflow.has(el)) {
              overflow.set(el, { t: +t.toFixed(1), text: el.textContent.trim().slice(0, 24), top: Math.round(rc.top), bottom: Math.round(rc.bottom), left: Math.round(rc.left), right: Math.round(rc.right) });
            }
          }
          // 两个同时可见的文字块互相压住
          for (let i = 0; i < vis.length; i++) {
            for (let j = i + 1; j < vis.length; j++) {
              const a = vis[i];
              const b = vis[j];
              if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
              const ix = Math.min(a.rc.right, b.rc.right) - Math.max(a.rc.left, b.rc.left);
              const iy = Math.min(a.rc.bottom, b.rc.bottom) - Math.max(a.rc.top, b.rc.top);
              if (ix <= 0 || iy <= 0) continue;
              const minArea = Math.min(a.rc.width * a.rc.height, b.rc.width * b.rc.height);
              if ((ix * iy) / minArea < 0.12) continue;
              const key = `${blocks.indexOf(a.el)}-${blocks.indexOf(b.el)}`;
              if (!overlaps.has(key)) {
                overlaps.set(key, { t: +t.toFixed(1), a: a.el.textContent.trim().slice(0, 16), b: b.el.textContent.trim().slice(0, 16) });
              }
            }
          }
        }
        const reveals = blocks.map((el) => ({
          text: el.textContent.trim().slice(0, 16),
          len: el.textContent.trim().length,
          at: firstSeen.has(el) ? firstSeen.get(el) : null,
        }));
        return { overflow: [...overflow.values()], overlaps: [...overlaps.values()], reveals };
      },
      width,
      height,
      duration
    );

    const issues = r.overflow.map((o) => ({ type: 'overflow', ...o }));
    for (const o of r.overlaps.slice(0, 6)) issues.push({ type: 'overlap', ...o });

    // 逐段出现检查：正文段落（排除最长的标题类短文本无法区分，这里取全部文字块）
    const shown = r.reveals.filter((x) => x.at !== null);
    if (shown.length >= 4) {
      const sorted = [...shown].sort((a, b) => a.at - b.at);
      let maxSame = 0;
      for (let i = 0; i < sorted.length; i++) {
        let n = 0;
        for (let j = i; j < sorted.length && sorted[j].at - sorted[i].at <= 0.25; j++) n++;
        maxSame = Math.max(maxSame, n);
      }
      const atZero = shown.filter((x) => x.at <= 0.05).length;
      if (maxSame >= Math.max(3, Math.ceil(shown.length * 0.5)) || atZero >= 2) {
        issues.push({
          type: 'reveal',
          detail: sorted.map((x) => `「${x.text}」${x.at}s`).join('，'),
          same: maxSame,
          total: shown.length,
        });
      }
    }
    return issues;
  } finally {
    await page.close().catch(() => {});
  }
}

/**
 * 按真实排版重新分页（在无头浏览器里量每一段的实际高度）：
 * - 所有段落按顺序装进页面，一页装到底部留白线放不下了才翻到下一页；
 * - 一段太长、单独一页都放不下时按标点拆开；页面还剩不少空位而下一段放不下时，按句号拆开先把这一页填满；
 * - 再按总时长重算段落出场和翻页时间。
 * 返回 { html, pages, paras }；结构不符合骨架时返回 { html: null, reason }，保留模型原稿。
 */
export async function paginateMotion(id, { width, height, duration, gap }) {
  const page = await openMotionPage(id, { width, height });
  try {
    return await page.evaluate(paginateInPage, { W: width, H: height, D: duration, gap });
  } finally {
    await page.close().catch(() => {});
  }
}

/* 在页面里执行：只能用自身作用域内的变量 */
function paginateInPage({ W, H, D, gap }) {
  const pages = [...document.querySelectorAll('section.page')];
  const paras = [...document.querySelectorAll('section.page .para')].filter((p) => !p.parentElement.closest('.para'));
  if (!pages.length || !paras.length) return { html: null, reason: '没有找到 section.page / .para 结构' };
  const hasOwnText = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  for (const pg of pages) {
    if (hasOwnText(pg)) return { html: null, reason: '页面里直接写了文字' };
    for (const el of pg.querySelectorAll('*')) {
      if (!el.closest('.para, .title') && hasOwnText(el)) return { html: null, reason: `页面里有段落以外的文字「${el.textContent.trim().slice(0, 16)}」` };
    }
  }
  if ([...document.querySelectorAll('section.page .title')].some((t) => !pages[0].contains(t))) {
    return { html: null, reason: '标题不在第 1 页' };
  }
  const firstCont = pages[0].querySelector('.para')?.parentElement;
  if (!firstCont) return { html: null, reason: '第 1 页没有段落' };

  const secs = (v) => {
    const s = String(v || '').split(',')[0].trim();
    const x = parseFloat(s);
    return Number.isFinite(x) ? (s.endsWith('ms') ? x / 1000 : x) : NaN;
  };
  const clamp = (x, lo, hi, dflt) => (Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : dflt);
  // 冻结动画前先读出动画时长（冻结后 computed 值会变成 0）
  const csFirst = getComputedStyle(paras[0]);
  const REVEAL = clamp(secs(csFirst.animationDuration), 0.2, 1.5, 0.6);
  const firstAt = clamp(secs(csFirst.animationDelay), 0.2, 2, 0.8);
  const leaveEl = document.querySelector('section.page.leave');
  const LEAVE = leaveEl ? clamp(secs(getComputedStyle(leaveEl).animationDuration), 0.2, 1.2, 0.5) : 0.5;

  // 页内注释（「第 2 页」「最后一页不要加 leave」之类）复制到新页面后会误导，去掉
  for (const pg of pages) {
    const w = document.createTreeWalker(pg, NodeFilter.SHOW_COMMENT);
    const cm = [];
    for (let c; (c = w.nextNode()); ) cm.push(c);
    cm.forEach((c) => c.remove());
  }

  // 新页面用第 2 页（没有就用第 1 页）做模板，记住段落容器的位置
  const tplSrc = pages.find((pg, i) => i > 0 && pg.querySelector('.para')) || pages[0];
  const tplPath = [];
  for (let n = tplSrc.querySelector('.para').parentElement; n !== tplSrc; n = n.parentElement) {
    tplPath.unshift([...n.parentElement.children].indexOf(n));
  }
  const tpl = tplSrc.cloneNode(true);

  // 量尺寸时去掉动画（transform / filter 会影响量出来的位置）
  const freeze = document.createElement('style');
  freeze.textContent = '*,*::before,*::after{animation:none!important;transition:none!important}';
  document.head.appendChild(freeze);

  const limit = H - Math.round(H * 0.06); // 底部留 6% 空白
  const fits = (el) => el.getBoundingClientRect().bottom <= limit + 0.5;
  const lineHeight = (el) => {
    const cs = getComputedStyle(el);
    return parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.65 || 80;
  };
  const NO_START = /[。！？!?；;…，,、：:）)」』”’"'》\s]/;
  const STRONG = /[。！？!?；;…]/;
  const WEAK = /[。！？!?；;…，,、：:]/;

  // 把段落从开头拆出一截，让它正好放进本页；成功时返回插在原段落前面的那一截
  const splitFit = (p, mode) => {
    const nodes = [];
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let acc = 0;
    for (let n; (n = walker.nextNode()); ) {
      nodes.push({ n, start: acc });
      acc += n.data.length;
    }
    const text = nodes.map((x) => x.n.data).join('');
    const pos = (k) => {
      for (let j = nodes.length - 1; j >= 0; j--) if (k >= nodes[j].start) return [nodes[j].n, k - nodes[j].start];
    };
    const rc = p.getBoundingClientRect();
    const cs = getComputedStyle(p);
    const top = rc.top + parseFloat(cs.paddingTop || 0) + parseFloat(cs.borderTopWidth || 0);
    const lh = lineHeight(p);
    const range = document.createRange();
    const headFits = (k) => {
      range.setStart(p, 0);
      range.setEnd(...pos(k));
      const rects = [...range.getClientRects()].filter((r) => r.width > 0);
      if (!rects.length) return false;
      const bottom = Math.max(...rects.map((r) => r.bottom));
      const line = Math.floor((bottom - 1 - top) / lh);
      return top + (line + 1) * lh <= limit + 0.5;
    };
    const valid = (k, re) => re.test(text[k - 1]) && !NO_START.test(text[k]) && text.slice(0, k).trim() && text.slice(k).trim();
    const tries = mode === 'any' ? [WEAK, /[\s\S]/] : [STRONG];
    for (const re of tries) {
      for (let k = text.length - 1; k > 0; k--) {
        if (!valid(k, re) || !headFits(k)) continue;
        range.setStart(p, 0);
        range.setEnd(...pos(k));
        const head = p.cloneNode(false);
        head.removeAttribute('id');
        head.appendChild(range.extractContents());
        p.before(head);
        return head;
      }
    }
    return null;
  };

  const newPage = (prev) => {
    const pg = tpl.cloneNode(true);
    const cont = tplPath.reduce((n, i) => n.children[i], pg);
    pg.querySelectorAll('.para, .title').forEach((e) => e.remove());
    pg.removeAttribute('id');
    prev.page.after(pg);
    return { page: pg, cont, items: [] };
  };

  paras.forEach((p) => p.remove());
  pages.slice(1).forEach((pg) => pg.remove());
  for (let s = pages[0].nextSibling; s && s.nodeType === 3 && !s.textContent.trim(); s = pages[0].nextSibling) s.remove();
  pages[0].after('\n');
  const out = [{ page: pages[0], cont: firstCont, items: [] }];
  let cur = out[0];
  const queue = [...paras];
  for (let i = 0, guard = 0; i < queue.length && guard < 2000; i++, guard++) {
    const p = queue[i];
    cur.cont.appendChild(p);
    if (fits(p)) {
      cur.items.push(p);
      continue;
    }
    const empty = !cur.items.length;
    const room = limit - p.getBoundingClientRect().top;
    const head = empty ? splitFit(p, 'any') : room >= lineHeight(p) * 4 ? splitFit(p, 'strong') : null;
    if (head) cur.items.push(head);
    else if (empty) {
      // 实在拆不开，只能原样放下（自检会报告）
      cur.items.push(p);
      continue;
    }
    p.remove();
    cur = newPage(cur);
    out.push(cur);
    i--; // 在新的一页重新放这一段（或拆剩的部分）
  }

  // 时间轴：每段出现后停留 gap × 长度系数 × s 再出下一段（长段落停得久，长度和中位数相当的段落就是 gap）；
  // 页尾那段至少停 1 秒再翻页；s 按总时长自动伸缩
  const P = out.length;
  const items = out.flatMap((pg, k) => pg.items.map((el, j) => ({ el, k, pageEnd: j === pg.items.length - 1 })));
  const N = items.length;
  const TURN = REVEAL + LEAVE + 0.1;
  const HOLD = 1.0;
  const lens = items.map((x) => x.el.textContent.replace(/\s/g, '').length || 1);
  // 参考长度取段落长度中位数（限制在 12~40 字，避免段落很少时被一段超长文字带偏）
  const ref = Math.min(40, Math.max(12, [...lens].sort((a, b) => a - b)[Math.floor(N / 2)] || 1));
  const dwell = lens.map((L, i) => {
    const d = gap * Math.min(10, Math.max(0.5, 0.4 + (0.6 * L) / ref));
    return items[i].pageEnd && items[i].k < P - 1 ? Math.max(d, HOLD) : d;
  });
  const fixed = firstAt + (P - 1) * TURN + REVEAL;
  const sumMid = dwell.slice(0, -1).reduce((a, b) => a + b, 0);
  let s = (D - fixed) / (sumMid + dwell[N - 1]);
  if (dwell[N - 1] * s < 1.2) s = (D - fixed - 1.2) / sumMid; // 结尾至少完整停留 1.2 秒
  s = Number.isFinite(s) ? Math.min(2, Math.max(0.45, s)) : 1;
  let t = firstAt;
  const times = [];
  const leaves = [];
  items.forEach((x, i) => {
    times.push(t);
    if (i === N - 1) return;
    if (items[i + 1].k === x.k) t += dwell[i] * s;
    else {
      const at = t + REVEAL + dwell[i] * s;
      leaves.push(at);
      t = at + LEAVE + 0.1;
    }
  });
  // 总时长实在太短：整体压缩
  const latest = D - 1.2 - REVEAL; // 最后一段的最晚出场时间
  const last = times[times.length - 1];
  const squeeze = last > latest && last > firstAt ? Math.max(0, latest - firstAt) / (last - firstAt) : 1;
  const fmt = (x) => `${+(firstAt + (x - firstAt) * squeeze).toFixed(2)}s`;

  let n = 0;
  out.forEach((pg, k) => {
    pg.items.forEach((p) => (p.style.animationDelay = fmt(times[n++])));
    if (k < P - 1) {
      pg.page.classList.add('leave');
      pg.page.style.animationDelay = fmt(leaves[k]);
    } else {
      pg.page.classList.remove('leave');
      pg.page.style.removeProperty('animation-delay');
      if (!pg.page.getAttribute('style')) pg.page.removeAttribute('style');
    }
    // 整理缩进，方便在代码面板里阅读
    [...pg.cont.childNodes].forEach((c) => c.nodeType === 3 && !c.textContent.trim() && c.remove());
    [...pg.cont.children].forEach((c) => c.before('\n    '));
    pg.cont.append('\n  ');
    if (k > 0) pg.page.before('\n\n  ');
  });

  freeze.remove();
  // 模型删掉了 .leave 的动画规则时补上，避免前后两页叠在一起
  if (P > 1 && getComputedStyle(out[0].page).animationName === 'none') {
    const st = document.createElement('style');
    st.textContent = `.page.leave{animation:pageOut ${LEAVE}s ease-in both}@keyframes pageOut{from{opacity:1}to{opacity:0}}`;
    document.head.appendChild(st);
  }

  document.querySelectorAll('[data-runtime], script').forEach((e) => e.remove());
  return { html: '<!doctype html>\n' + document.documentElement.outerHTML, pages: P, paras: N };
}

/** 逐帧渲染文字动画为 MP4 */
export async function renderMotionVideo(id, { width, height, duration, fps = 30, out, bgm, onProgress }) {
  const page = await openMotionPage(id, { width, height });
  const total = Math.max(1, Math.round(duration * fps));
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-'];
  if (bgm) args.push('-stream_loop', '-1', '-i', bgm);
  args.push('-map', '0:v');
  if (bgm) {
    const fadeAt = Math.max(0, duration - 1.5).toFixed(2);
    args.push('-map', '1:a', '-af', `afade=t=in:st=0:d=0.4,afade=t=out:st=${fadeAt}:d=1.5`, '-c:a', 'aac', '-b:a', '192k');
  }
  args.push('-t', duration.toFixed(3), '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p', '-r', String(fps), '-movflags', '+faststart', out);

  const ff = spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'] });
  let ffErr = '';
  ff.stderr.on('data', (d) => (ffErr += d));
  const exited = once(ff, 'close');
  try {
    for (let i = 0; i < total; i++) {
      await page.evaluate((t) => window.__seek(t), i / fps);
      const buf = await page.screenshot({ type: 'jpeg', quality: 94, optimizeForSpeed: true });
      if (!ff.stdin.write(buf)) await once(ff.stdin, 'drain');
      if (onProgress && (i % 5 === 0 || i === total - 1)) onProgress((i + 1) / total);
    }
    ff.stdin.end();
    const [code] = await exited;
    if (code !== 0) throw new Error(`ffmpeg 编码失败：${ffErr.slice(-500)}`);
  } catch (e) {
    try {
      ff.kill('SIGKILL');
    } catch {}
    throw e;
  } finally {
    await page.close().catch(() => {});
  }
  return out;
}

/** 截取某个时间点的画面（用作封面缩略图） */
export async function motionSnapshot(id, { width, height, t, file }) {
  const page = await openMotionPage(id, { width, height });
  try {
    await page.evaluate((t) => window.__seek(t), t);
    await page.screenshot({ path: file, type: 'jpeg', quality: 85 });
  } finally {
    await page.close().catch(() => {});
  }
}

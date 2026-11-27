import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { store, newId } from './store.js';
import { dirs } from './config.js';
import { streamChat } from './fal.js';
import { copyLibraryMusic } from './library.js';
import {
  MOTION_SYSTEM,
  MOTION_RATIOS,
  MOTION_THEMES,
  MOTION_PACE,
  buildMotionPrompt,
  extractHTML,
  suggestMotionDuration,
} from './prompts.js';
import { checkMotionLayout, paginateMotion, renderMotionVideo, motionSnapshot, serial } from './renderer.js';

const outDir = (id) => path.join(dirs.outputs, id);
const fileUrl = (id, name) => `/files/outputs/${id}/${name}`;

function normalizeInput(body) {
  const text = String(body.text || '').trim();
  if (!text) throw new Error('请先输入文字内容');
  if (text.length > 3000) throw new Error('文字太长了，请控制在 3000 字以内');
  const ratio = MOTION_RATIOS[body.ratio] ? body.ratio : '9:16';
  const theme = MOTION_THEMES[body.theme] ? body.theme : 'sunny';
  const pace = MOTION_PACE[body.pace] ? body.pace : 'normal';
  let duration = parseInt(body.duration, 10);
  if (!Number.isFinite(duration)) duration = suggestMotionDuration(text, pace);
  duration = Math.min(90, Math.max(4, duration));
  return { text, title: String(body.title || '').trim().slice(0, 40), ratio, theme, pace, duration };
}

/**
 * 流式调用 DeepSeek 并处理一次完整的「写代码 → 自检 → 必要时修复」流程
 * send(event, data) 用于推送 SSE
 */
async function writeCode(id, messages, send) {
  const job = store.get(id);
  const { w, h } = job.size;
  const duration = job.input.duration;

  const runOnce = async (msgs, stage) => {
    send('stage', { stage });
    let content = '';
    let thinking = 0;
    for await (const chunk of streamChat({ messages: msgs, maxTokens: 16000, temperature: 0.65 })) {
      if (chunk.type === 'content') {
        content += chunk.text;
        send('code', { text: chunk.text });
      } else {
        thinking += chunk.text.length;
        send('think', { text: chunk.text, total: thinking });
      }
    }
    return content;
  };

  // 分页不再靠模型估算：按真实排版把每页装满再翻页，并重算出场时间
  const relayout = async () => {
    const r = await serial(() =>
      paginateMotion(id, { width: w, height: h, duration, gap: MOTION_PACE[job.input.pace] || 0.8 })
    ).catch((e) => ({ html: null, reason: e.message }));
    if (r.html) {
      html = r.html;
      saveHtml(id, html);
    } else console.warn(`[motion ${id}] 自动分页跳过：${r.reason}`);
  };

  let reply = await runOnce(messages, 'writing');
  let html = extractHTML(reply);
  saveHtml(id, html);

  send('stage', { stage: 'checking' });
  await relayout();
  let issues = await serial(() => checkMotionLayout(id, { width: w, height: h, duration }));
  if (issues.length) {
    const overflow = issues.filter((i) => i.type === 'overflow');
    const overlap = issues.filter((i) => i.type === 'overlap');
    const reveal = issues.find((i) => i.type === 'reveal');
    const parts = [];
    if (overlap.length) {
      parts.push(
        `· 文字互相重叠：\n${overlap
          .map((i) => `- 第 ${i.t} 秒，「${i.a}」和「${i.b}」压在一起`)
          .join('\n')}\n通常是上一页没有按时淡出、或段落用了绝对定位。请严格按骨架：每页一个 <section class="page">，页内文档流排版，除最后一页外都加 class="leave" 并设置正确的 animation-delay，下一页内容要在上一页淡出之后才出现。`
      );
    }
    if (overflow.length) {
      parts.push(
        `· 有文字超出画布：\n${overflow
          .slice(0, 8)
          .map((i) => `- 第 ${i.t} 秒，「${i.text}」（上 ${i.top}px，下 ${i.bottom}px，左 ${i.left}px，右 ${i.right}px；画布 ${w}×${h}）`)
          .join('\n')}\n请减少每页内容并增加分页、或适当缩小字号与间距，确保任何时刻所有文字都完整显示在画布内（底部至少留 ${Math.round(h * 0.06)}px）。`
      );
    }
    if (reveal) {
      parts.push(
        `· 段落没有逐段出现：有 ${reveal.same} 个文字块几乎在同一时间出现。实测各文字块首次可见的时间：${reveal.detail}。\n常见原因是 animation 简写（如 .body p { animation: … }）的优先级更高，把每段单独写的 animation-delay 覆盖成了 0。请把每一段的 animation-delay 直接写在该元素的 style 属性里（例如 <p class="para" style="animation-delay:1.4s">），并确保每段按顺序间隔出现。`
      );
    }
    send('issues', { issues });
    send('reset', {});
    const fixMsgs = [
      ...messages,
      { role: 'assistant', content: '```html\n' + html + '\n```' },
      {
        role: 'user',
        content: `我用无头浏览器逐帧检查了你的动画，发现以下问题：\n${parts.join('\n\n')}\n\n其余风格与时间轴规则保持不变。只输出修复后的完整 HTML。`,
      },
    ];
    reply = await runOnce(fixMsgs, 'fixing');
    html = extractHTML(reply);
    saveHtml(id, html);
    messages = fixMsgs;
    send('stage', { stage: 'checking' });
    await relayout();
    issues = await serial(() => checkMotionLayout(id, { width: w, height: h, duration }));
  }

  const thumb = path.join(outDir(id), 'thumb.jpg');
  await serial(() => motionSnapshot(id, { width: w, height: h, t: Math.max(0, duration - 0.4), file: thumb })).catch(() => {});

  store.update(id, {
    status: 'ready',
    message: '',
    error: '',
    qa: issues,
    thumb: fs.existsSync(thumb) ? `${fileUrl(id, 'thumb.jpg')}?v=${Date.now()}` : '',
    conversation: [...messages, { role: 'assistant', content: reply }],
    revision: (store.get(id).revision || 0) + 1,
  });
}

function saveHtml(id, html) {
  fs.mkdirSync(outDir(id), { recursive: true });
  fs.writeFileSync(path.join(outDir(id), 'index.html'), html);
  store.update(id, { html });
}

export async function generateMotion(body, send) {
  const input = normalizeInput(body);
  const id = newId('m_');
  const { w, h } = MOTION_RATIOS[input.ratio];
  store.create({
    id,
    kind: 'motion',
    title: input.title || input.text.replace(/\s+/g, ' ').slice(0, 40),
    status: 'generating',
    message: 'DeepSeek 正在编写动画代码…',
    input,
    size: { w, h },
  });
  send('job', { id, size: { w, h }, duration: input.duration });
  const messages = [
    { role: 'system', content: MOTION_SYSTEM },
    { role: 'user', content: buildMotionPrompt(input) },
  ];
  try {
    await writeCode(id, messages, send);
    send('done', { job: publicMotion(store.get(id)) });
  } catch (e) {
    console.error(`[motion ${id}]`, e);
    store.update(id, { status: store.get(id)?.html ? 'ready' : 'failed', error: e.message, message: '' });
    send('error', { message: e.message, job: publicMotion(store.get(id)) });
  }
}

export async function reviseMotion(id, instruction, send) {
  const job = store.get(id);
  if (!job || job.kind !== 'motion') throw new Error('任务不存在');
  if (!job.html) throw new Error('还没有可修改的代码');
  const ins = String(instruction || '').trim();
  if (!ins) throw new Error('请描述想怎么改');
  const base = job.conversation?.length
    ? job.conversation.slice(0, 2)
    : [
        { role: 'system', content: MOTION_SYSTEM },
        { role: 'user', content: buildMotionPrompt(job.input) },
      ];
  const messages = [
    ...base,
    { role: 'assistant', content: '```html\n' + job.html + '\n```' },
    {
      role: 'user',
      content: `请在保持整体风格和时间轴规则不变的前提下，按下面的要求修改：\n${ins}\n只输出修改后的完整 HTML。`,
    },
  ];
  store.update(id, { status: 'generating', message: '正在按要求修改动画…', error: '' });
  send('job', { id, size: job.size, duration: job.input.duration });
  try {
    await writeCode(id, messages, send);
    send('done', { job: publicMotion(store.get(id)) });
  } catch (e) {
    store.update(id, { status: 'ready', error: e.message, message: '' });
    send('error', { message: e.message, job: publicMotion(store.get(id)) });
  }
}

export function saveMotionCode(id, html) {
  const job = store.get(id);
  if (!job || job.kind !== 'motion') throw new Error('任务不存在');
  const s = String(html || '').trim();
  if (!/<html|<body|<style/i.test(s)) throw new Error('代码里需要包含 HTML 结构');
  saveHtml(id, s);
  store.update(id, { status: 'ready', revision: (job.revision || 0) + 1, error: '' });
  return publicMotion(store.get(id));
}

export function renderMotion(id, bgmFile, bgmId) {
  const job = store.get(id);
  if (!job || job.kind !== 'motion') throw new Error('任务不存在');
  if (!job.html) throw new Error('还没有动画代码');
  if (job.status === 'rendering') throw new Error('正在渲染中');
  const libraryBgm = path.join(outDir(id), '.library-bgm');
  let bgm = '';
  if (bgmFile) {
    bgm = path.join(outDir(id), `bgm${path.extname(bgmFile.originalname || '.mp3').slice(0, 6) || '.mp3'}`);
    fs.mkdirSync(outDir(id), { recursive: true });
    fs.renameSync(bgmFile.path, bgm);
  }
  store.update(id, { status: 'rendering', progress: 0, message: '排队渲染中…', renderError: '' });
  serial(async () => {
    const { w, h } = job.size;
    const name = `motion_${Date.now().toString(36)}.mp4`;
    const out = path.join(outDir(id), name);
    if (!bgmFile && bgmId !== '') {
      store.update(id, { message: '正在读取音乐库配乐…' });
      bgm = await copyLibraryMusic(libraryBgm, bgmId);
    }
    store.update(id, { message: '正在逐帧渲染…' });
    let last = 0;
    await renderMotionVideo(id, {
      width: w,
      height: h,
      duration: job.input.duration,
      fps: 30,
      out,
      bgm,
      onProgress: (p) => {
        if (p - last >= 0.02 || p === 1) {
          last = p;
          store.update(id, { progress: +p.toFixed(3) });
        }
      },
    });
    for (const f of fs.readdirSync(outDir(id))) {
      if (f.startsWith('motion_') && f !== name) fs.rmSync(path.join(outDir(id), f), { force: true });
    }
    store.update(id, { status: 'done', progress: 1, message: '', final: { url: fileUrl(id, name), at: Date.now(), revision: job.revision } });
  }).finally(() => {
    if (!bgmFile) fs.rmSync(libraryBgm, { force: true });
  }).catch((e) => {
    console.error(`[render ${id}]`, e);
    store.update(id, { status: 'ready', message: '', renderError: `渲染失败：${e.message}` });
  });
  return publicMotion(store.get(id));
}

export function publicMotion(job) {
  if (!job) return null;
  const { conversation, ...rest } = job;
  return rest;
}

export function recoverMotionJobs() {
  for (const j of store.list('motion')) {
    if (j.status === 'generating') store.update(j.id, { status: j.html ? 'ready' : 'failed', error: j.html ? '' : '服务重启导致生成中断，请重试' });
    if (j.status === 'rendering') store.update(j.id, { status: 'ready', renderError: '服务重启导致渲染中断，请重新导出' });
  }
}

export function removeMotionFiles(id) {
  fs.rmSync(outDir(id), { recursive: true, force: true });
}

/**
 * 给 iframe / Puppeteer 用的动画页面：注入字体与时间控制脚本。
 * 返回 { html, nonce }：CSP 只放行带 nonce 的运行时脚本，AI 生成代码里的任何脚本 / 内联事件都不会执行。
 */
export function motionPageHTML(job) {
  const nonce = crypto.randomBytes(16).toString('base64');
  let html = String(job.html || '');
  html = html.replace(/<script\b[\s\S]*?<\/script>/gi, '');
  // data-runtime：自动分页把页面存回去时据此去掉这些注入的节点
  const head = `<meta charset="utf-8" data-runtime><link rel="stylesheet" href="/shared/fonts.css" data-runtime><style data-runtime>html,body{margin:0;padding:0}</style>`;
  if (/<head[^>]*>/i.test(html)) html = html.replace(/<head[^>]*>/i, (m) => m + head);
  else if (/<html[^>]*>/i.test(html)) html = html.replace(/<html[^>]*>/i, (m) => m + '<head>' + head + '</head>');
  else html = head + html;

  const runtime = `<script nonce="${nonce}">
(function(){
  var DUR=${Number(job.input.duration) || 10};
  var RENDER=/[?&]render=1/.test(location.search);
  function list(){return document.getAnimations?document.getAnimations():[];}
  function seek(t){var a=list();for(var i=0;i<a.length;i++){try{a[i].pause();a[i].currentTime=t*1000;}catch(e){}}if(typeof window.renderAt==='function'){try{window.renderAt(t);}catch(e){}}}
  window.__duration=DUR;window.__seek=seek;
  window.__ready=document.fonts?Promise.all([400,700,800,900].map(function(w){return document.fonts.load(w+' 40px PuHuiTi','字').catch(function(){});})).then(function(){return document.fonts.ready;}):Promise.resolve();
  seek(0);
  if(RENDER)return;
  var playing=true,t=0,last=null,lastPost=0;
  function post(force){var now=performance.now();if(force||now-lastPost>80){lastPost=now;try{parent.postMessage({__motion:1,t:t,playing:playing,duration:DUR},'*');}catch(e){}}}
  function loop(ts){if(last===null)last=ts;var dt=Math.min(0.1,(ts-last)/1000);last=ts;if(playing){t+=dt;if(t>=DUR){t=0;}}seek(t);post();requestAnimationFrame(loop);}
  window.addEventListener('message',function(e){var d=e.data||{};if(d.cmd==='play'){playing=true;}else if(d.cmd==='pause'){playing=false;}else if(d.cmd==='seek'){t=Math.max(0,Math.min(DUR,+d.t||0));seek(t);}else if(d.cmd==='restart'){t=0;playing=true;}post(true);});
  window.__ready.then(function(){requestAnimationFrame(loop);});
})();
</script>`;
  if (/<\/body>/i.test(html)) html = html.replace(/<\/body>/i, () => runtime + '</body>');
  else html += runtime;
  return { html, nonce };
}

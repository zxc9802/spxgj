import { TEMPLATES, slotsOf, templateSpecForPrompt } from '../public/shared/templates.js';
import { LANGS, countUnits, estimateSpeechSeconds, suggestDuration } from '../public/shared/speech.js';

export { LANGS, estimateSpeechSeconds, suggestDuration };

/* ------------------------------------------------------------------ */
/* 口播视频（H3 全能参考）提示词                                         */
/* ------------------------------------------------------------------ */

const clean = (s) => String(s || '').replace(/[<>]/g, '').trim();
const fmtSec = (x) => (Math.round(x * 10) / 10).toString();

/**
 * 告诉模型：全片只有这一段台词、大概多久说完、多出来的时间怎么用
 * （只写「逐字说出」管不住剩下的几秒，模型会自己编话填满）
 */
function timingLines({ script, language, duration, speechRate }) {
  const L = LANGS[language] || LANGS.zh;
  const n = countUnits(script, language);
  if (!n || !duration) return [];
  const sec = estimateSpeechSeconds(script, language, speechRate);
  const spare = duration - sec;
  const unit = L.unit === 'word' ? '个单词' : '个字';
  const out = [`全片只有上面这一段台词，共约 ${n} ${unit}，正常语速约 ${fmtSec(sec)} 秒说完；视频总长 ${duration} 秒。`];
  if (spare >= 0.3) {
    out.push('多出来的时间靠稍微放慢语速、在句与句之间自然停顿来消化，绝不要为了填满时间而加话。');
  } else {
    out.push(`台词要在 ${duration} 秒内完整说完，语速自然紧凑，句间不要拖长停顿。`);
  }
  out.push('说完最后一个字就停止说话：嘴巴闭上，微笑看着镜头、轻轻点头，保持这个状态一直到视频结束。');
  out.push('不要开场白，不要问候，不要总结或道谢，不要重复任何一句；除了这段台词，不说任何其他的话。');
  return out;
}

/** 口播形式：只靠提示词把动作和镜头固定下来（不发参考视频） */
const STYLE_OPENING = {
  walk: (o) =>
    [
      `一条${o}真人口播短视频（走动口播）。`,
      '动作：主讲人站在场景里面对镜头讲解，边说边慢慢向前走一两小步，身体随说话自然轻微地左右摆动，偶尔抬手做自然的讲解手势，始终看着镜头，表情生动、亲切有感染力。',
      '镜头：手持跟拍的中景，膝盖以上入镜，人物在画面中间；镜头随人物轻微晃动、缓慢向前推近，像用手机随手拍的真实户外口播，不切镜头、不转场。',
    ].join('\n'),
  sit: (o) =>
    [
      `一条${o}真人口播短视频（坐姿口播）。`,
      '动作：主讲人端坐在一把椅子上，身体放松，双手自然搭在扶手或腿上，正对镜头讲解；身体和腿基本保持不动，只有自然的表情、轻微点头和偶尔的小幅手势，神态从容稳重。',
      '镜头：固定机位，正前方平视拍摄，大半身到全身入镜（能看到椅子），人物在画面中间；画面稳定不晃动，不推拉、不切镜头、不转场。',
    ].join('\n'),
};

/**
 * style:  'walk' | 'sit'（口播形式）
 * styleScene: 没有场景图时的默认场景描述
 * images: [{role:'person'|'scene'|'style'}]
 * audios: [{mode:'voice'|'dialogue'|'bgm'}]
 */
export function buildTalkPrompt({
  script,
  language = 'zh',
  extra = '',
  ratio = '9:16',
  style = 'walk',
  styleScene = '',
  images = [],
  audios = [],
  duration = 0,
  speechRate = 0,
}) {
  const L = LANGS[language] || LANGS.zh;
  const orient = ['9:16', '3:4'].includes(ratio) ? '竖屏' : ratio === '1:1' ? '方形' : '横屏';
  const parts = [];

  parts.push((STYLE_OPENING[style] || STYLE_OPENING.walk)(orient));
  parts.push('口型与台词精准同步；画面清晰，光线柔和自然，有真实的生活质感；画面中不要出现任何文字、字幕、标题、花字或水印。');

  const tagOf = (i) => `<Picture ${i + 1}>`;
  const persons = images.map((img, i) => (['scene', 'style'].includes(img.role) ? null : tagOf(i))).filter(Boolean);
  const scenes = images.map((img, i) => (img.role === 'scene' ? tagOf(i) : null)).filter(Boolean);

  // 人物
  if (persons.length === 1) {
    parts.push(`主讲人就是${persons[0]}中的人物，面部特征、发型、身材和服装与${persons[0]}保持一致。`);
  } else if (persons.length > 1) {
    parts.push(
      `主讲人就是${persons[0]}中的人物，面部特征、发型、身材和服装与${persons[0]}保持一致；${persons.slice(1).join('、')}中的人物一同出镜，与主讲人自然互动。`
    );
  }

  // 场景
  if (scenes.length) {
    parts.push(`场景以${scenes.join('、')}为准：就在${scenes[0]}所示的环境中拍摄，保持其环境、布局、光线与氛围。`);
    if (clean(extra)) parts.push(`补充要求：${clean(extra)}。`);
  } else if (clean(extra)) {
    parts.push(`场景与风格：${clean(extra)}。`);
  } else if (styleScene) {
    parts.push(`场景：${styleScene}。`);
  }

  // 风格参考图
  images.forEach((img, i) => {
    if (img.role === 'style') parts.push(`整体色调、光影和画面质感参考${tagOf(i)}。`);
  });

  // 声音与台词
  let dialogueFromAudio = false;
  let voiceSet = false;
  audios.forEach((a, i) => {
    const tag = `<Audio ${i + 1}>`;
    if (a.mode === 'dialogue') {
      dialogueFromAudio = true;
      parts.push(`沿用${tag}中的原始对白与音色，主讲人口型与${tag}精准同步。`);
    } else if (a.mode === 'bgm') {
      parts.push(`${tag}仅作为背景音乐，音量明显低于人声。`);
    } else if (!voiceSet) {
      voiceSet = true;
      parts.push(`主讲人的声音使用${tag}的音色和说话气质，用${L.name}说出下面的新台词，不要复述${tag}的原始内容。`);
    }
  });

  const s = clean(script);
  if (s && !dialogueFromAudio) {
    if (!voiceSet) parts.push(`主讲人用自然、亲切、有感染力的${L.name}说出下面的台词。`);
    parts.push(`台词（逐字说出，不要增删）：\n<d>[${L.tag}] ${s}</d>`);
    parts.push(...timingLines({ script: s, language, duration, speechRate }));
  } else if (s && dialogueFromAudio) {
    parts.push(`视频内容围绕：${s}`);
  }
  return parts.join('\n');
}

/* ------------------------------------------------------------------ */
/* Gemini 读视频 → 花字文案 + 字幕                                       */
/* ------------------------------------------------------------------ */

function jsonSkeleton(lines) {
  const t = {};
  for (const tpl of TEMPLATES) {
    t[tpl.id] = {
      cover: slotsOf(tpl, 'cover').map(() => ''),
      body: slotsOf(tpl, 'body').map(() => ''),
    };
  }
  const out = { summary: '一句话概括视频内容', templates: t };
  if (lines?.length) out.lines = lines.map(() => '');
  else out.subtitles = [{ start: 0.0, end: 1.6, text: '', trans: '' }];
  return JSON.stringify(out);
}

const transTarget = (language) => (['zh', 'yue'].includes(language) ? '英文' : '简体中文');

export const OVERLAY_SYSTEM =
  '你是资深短视频运营和花字设计师，擅长为抖音、小红书、TikTok 口播视频写抓眼球的封面大字和标题花字。你会完整观看视频、听清每一句话。你只输出 JSON。';

/**
 * lines：按文案切好的字幕行。有 lines 时字幕直接用文案原文（时间来自单独的听写），
 * 这里只要每行的翻译；没有文案时让 Gemini 自己听写字幕。
 */
export function buildOverlayPrompt({ script = '', duration = 0, lines = [], language = 'zh', imported = false }) {
  const s = clean(script);
  // imported：用户上传的成片，不一定是口播，可能只有音乐和画面
  const langName = (LANGS[language] || LANGS.zh).name;
  const subtitleTask = lines.length
    ? `二、翻译字幕：下面是按口播文案切好的 ${lines.length} 行字幕，请逐行译成${transTarget(language)}，放进 lines 数组（行数、顺序与下面完全一致，每行一条译文，不要标点）：
${lines.map((l, i) => `${i + 1}. ${clean(l)}`).join('\n')}`
    : '二、生成字幕：按说话停顿切分，每条不超过 14 个汉字（英文不超过 8 个单词）；start / end 是精确的起止时间（秒，保留 1 位小数），覆盖全部说话内容、时间不重叠；text 用说话的原语言；trans 是翻译（原语言是中文就译成英文，否则译成简体中文）；字幕不要标点。' +
      (imported ? '如果视频里没有人说话（只有音乐或画面），subtitles 返回空数组，不要编造。' : '');
  const intro = imported
    ? `请完整观看这条短视频（时长约 ${duration ? duration.toFixed(1) : '未知'} 秒），看清画面内容，听清视频里说的每一句话（如果有人说话），然后完成两件事。`
    : `请完整观看这条口播视频（时长约 ${duration ? duration.toFixed(1) : '未知'} 秒），听清人物说的每一句话，然后完成两件事。`;
  return `${intro}

一、为下面 ${TEMPLATES.length} 套花字模板分别写文字（每一套都要写）：

${templateSpecForPrompt()}

写作要求：
- 内容必须来自视频实际讲的内容${imported ? '或画面' : ''}${s ? '（下方附口播原文案作参考）' : ''}，提炼最有吸引力的卖点、数字、人群或痛点；
- 封面要像爆款封面：短、狠、有记忆点，善用数字、地名、人群；
- 严格遵守每行字数上限，宁短勿长；行尾不要标点（问号可以保留）；
- 模板 B 的卖点行用「-」连接 3 个短卖点；
- 模板 D 的封面会全屏停留 3 秒，4 行连起来读要像一段有气势的喊话，最后一行落在利益承诺上；正片两行写成对仗的反差金句（如「朋友圈已死 / 视频号永生」）；
- 每套模板最多用 *星号* 包住 1 处最关键的词（数字、价格、利益点）做高亮，不要滥用；
- 花字语言与视频中说话的语言一致${imported ? `（视频里没人说话时用${langName}）` : ''}。

${subtitleTask}
${s ? `\n口播原文案：\n"""\n${s}\n"""\n` : ''}
严格按下面的 JSON 结构输出（数组长度保持一致），不要输出任何其他内容：
${jsonSkeleton(lines)}`;
}

/** 规整 Gemini 返回的结果；lineCount > 0 时取逐行翻译 */
export function normalizeOverlayResult(raw, duration = 0, lineCount = 0) {
  const out = { summary: String(raw?.summary || ''), templates: {}, subtitles: [], lines: [] };
  for (const tpl of TEMPLATES) {
    const src = raw?.templates?.[tpl.id] || {};
    const fix = (arr, kind) =>
      slotsOf(tpl, kind).map((_, i) => String((Array.isArray(arr) ? arr[i] : '') || '').replace(/[\r\n]+/g, ' ').trim());
    out.templates[tpl.id] = { cover: fix(src.cover, 'cover'), body: fix(src.body, 'body') };
  }
  if (lineCount) {
    const arr = Array.isArray(raw?.lines) ? raw.lines : [];
    out.lines = Array.from({ length: lineCount }, (_, i) => {
      const v = arr[i];
      return String((v && typeof v === 'object' ? v.trans ?? v.text : v) || '').replace(/[\r\n]+/g, ' ').trim();
    });
    return out;
  }
  const subs = Array.isArray(raw?.subtitles) ? raw.subtitles : [];
  let lastEnd = 0;
  for (const s of subs) {
    let start = Number(s?.start);
    let end = Number(s?.end);
    const text = String(s?.text || '').replace(/[\r\n]+/g, ' ').trim();
    if (!text || !Number.isFinite(start) || !Number.isFinite(end)) continue;
    start = Math.max(start, lastEnd);
    if (duration) end = Math.min(end, duration);
    if (end - start < 0.2) continue;
    out.subtitles.push({ start: +start.toFixed(2), end: +end.toFixed(2), text, trans: String(s?.trans || '').trim() });
    lastEnd = end;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Gemini 逐字听写（用于和文案校对，故意不给它看文案）                      */
/* ------------------------------------------------------------------ */

export const TRANSCRIBE_SYSTEM =
  '你是专业的听写校对员，只负责把视频里人物实际说出的话一字不落地记下来，并标注准确的时间。你只输出 JSON。';

export function buildTranscribePrompt({ duration = 0, language = 'zh' }) {
  const L = LANGS[language] || LANGS.zh;
  const word = L.unit === 'word';
  return `请逐字听写这条视频（时长约 ${duration ? duration.toFixed(1) : '未知'} 秒）里人物说出的每一句话，结果会用来和原文案逐字校对。

要求：
- 忠实记录实际听到的声音：多说的话、口误、重复、语气词、开场白、结尾的客套话都要原样写出来；不要润色、不要删减、不要补写没说出口的内容；
- 说话语言是${L.name}，用说话的原语言写${word ? '' : '，用简体中文书写'}；不要标点；
- 按自然停顿切成短句，每句不超过 ${word ? '6 个单词' : '10 个字'}；
- start / end 是这一句真正开口和说完的时刻（秒，保留 2 位小数），按先后顺序，时间不重叠；
- 没有人说话的部分不要输出，背景音乐里的歌词也不算。

严格按下面的 JSON 结构输出，不要输出任何其他内容：
{"segments":[{"start":0.00,"end":1.20,"text":""}]}`;
}

/** 规整听写结果：去掉空句，按时间排序，不重叠 */
export function normalizeTranscript(raw, duration = 0) {
  const arr = Array.isArray(raw?.segments) ? raw.segments : Array.isArray(raw) ? raw : [];
  const segs = arr
    .map((s) => ({ start: Number(s?.start), end: Number(s?.end), text: String(s?.text || '').replace(/[\r\n]+/g, ' ').trim() }))
    .filter((s) => s.text && Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
    .sort((a, b) => a.start - b.start);
  const out = [];
  for (const s of segs) {
    const prev = out[out.length - 1];
    const start = Math.max(0, prev ? Math.max(s.start, prev.end) : s.start);
    const end = duration ? Math.min(s.end, duration) : s.end;
    if (end - start < 0.05) continue;
    out.push({ start: +start.toFixed(2), end: +end.toFixed(2), text: s.text });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* DeepSeek 写文字动画代码                                               */
/* ------------------------------------------------------------------ */

export const MOTION_THEMES = {
  sunny: {
    name: '暖阳黄',
    gradient: 'linear-gradient(110deg, #FCAD40 0%, #FFC233 46%, #FFD52F 100%)',
    shape: 'rgba(246, 146, 28, 0.30)',
    title: '#7A1F0B',
    body: '#2A1608',
    accent: '#9C2E0E',
  },
  mint: {
    name: '薄荷绿',
    gradient: 'linear-gradient(110deg, #8FE3BF 0%, #B8F0C6 50%, #DDF8B5 100%)',
    shape: 'rgba(32, 160, 110, 0.24)',
    title: '#0D4A37',
    body: '#11251D',
    accent: '#0A7A55',
  },
  sakura: {
    name: '樱花粉',
    gradient: 'linear-gradient(110deg, #FFA8C0 0%, #FFC4D3 50%, #FFE2E9 100%)',
    shape: 'rgba(236, 84, 126, 0.24)',
    title: '#8B1437',
    body: '#36101E',
    accent: '#C9285A',
  },
  sky: {
    name: '晴空蓝',
    gradient: 'linear-gradient(110deg, #86C3FF 0%, #A9D6FF 50%, #D3EBFF 100%)',
    shape: 'rgba(36, 112, 214, 0.22)',
    title: '#0B3878',
    body: '#0F1E34',
    accent: '#1C58C8',
  },
  ink: {
    name: '墨夜金',
    gradient: 'linear-gradient(110deg, #17171D 0%, #22222B 55%, #2C2A33 100%)',
    shape: 'rgba(255, 206, 84, 0.14)',
    title: '#FFD34E',
    body: '#F1EEE6',
    accent: '#FF9A45',
  },
};

export const MOTION_RATIOS = {
  '9:16': { w: 1080, h: 1920 },
  '3:4': { w: 1080, h: 1440 },
  '1:1': { w: 1080, h: 1080 },
  '16:9': { w: 1920, h: 1080 },
};

export const MOTION_PACE = { slow: 1.15, normal: 0.8, fast: 0.5 };

export function suggestMotionDuration(text, pace = 'normal') {
  const chars = [...String(text || '').replace(/\s/g, '')].length;
  const paras = String(text || '').split(/\n+/).filter((l) => l.trim()).length || 1;
  const gap = MOTION_PACE[pace] || 0.8;
  const est = 1.2 + paras * gap + Math.ceil(chars / 240) * 1.6 + 1.6;
  return Math.min(60, Math.max(6, Math.round(est)));
}

export const MOTION_SYSTEM =
  '你是一名顶级的动态图形（Motion Graphics）前端工程师，擅长用纯 HTML + CSS @keyframes 做精致的竖屏短视频文字动画。你写的代码会被逐帧截图渲染为 MP4，所以必须严格遵守时间轴与画布规则。你只输出一个完整的 HTML 文档。';

export function buildMotionPrompt({ text, title = '', duration, ratio = '9:16', theme = 'sunny', pace = 'normal' }) {
  const { w: W, h: H } = MOTION_RATIOS[ratio] || MOTION_RATIOS['9:16'];
  const T = MOTION_THEMES[theme] || MOTION_THEMES.sunny;
  const portrait = H >= W;
  const k = W / 1080;
  const padX = Math.round((portrait ? 90 : 160) * k);
  const bodySize = Math.round((portrait ? 50 : 46) * (portrait ? k : 1));
  const titleSize = Math.round((portrait ? 76 : 70) * (portrait ? k : 1));
  const titleTop = Math.round(portrait ? H * 0.1 : H * 0.09);
  const bottomPad = Math.round(H * 0.06);
  const paraGap = Math.round(bodySize * 0.55);
  const lineH = bodySize * 1.65;
  const bodyTop = titleTop + titleSize * 1.35 * 2 + 56;
  const linesP1 = Math.max(4, Math.floor((H - bodyTop - bottomPad) / lineH) - 1);
  const linesPn = Math.max(4, Math.floor((H - titleTop - bottomPad) / lineH) - 1);
  const charsPerLine = Math.floor((W - padX * 2) / bodySize);
  const gap = MOTION_PACE[pace] || 0.8;
  const lastAt = Math.max(2, duration - 1.2).toFixed(1);
  const stroke = Math.round(40 * k);

  const skeleton = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>
  html, body { width: ${W}px; height: ${H}px; margin: 0; overflow: hidden; }
  body { position: relative; background: ${T.gradient}; font-family: 'PuHuiTi', sans-serif; }

  /* 背景装饰：大号几何描边，放在文字下层 */
  .deco { position: absolute; box-sizing: border-box; border: ${stroke}px solid ${T.shape}; pointer-events: none; }
  .ring { border-radius: 50%; }
  .rsq  { border-radius: 26%; }
  @keyframes drift  { 0%,100% { translate: 0 0; } 50% { translate: 26px -34px; } }
  @keyframes spin   { to { rotate: 360deg; } }

  /* 每一页铺满画布，内容从上往下自然排版 */
  .page { position: absolute; inset: 0; box-sizing: border-box; padding: ${titleTop}px ${padX}px 0; }
  .page.leave { animation: pageOut .5s ease-in both; }      /* 出场时间写在 style 的 animation-delay 上 */
  @keyframes pageOut { from { opacity: 1; } to { opacity: 0; } }

  .title { margin: 0 0 56px; text-align: center; color: ${T.title}; font-weight: 900; font-size: ${titleSize}px; line-height: 1.35;
           animation: rise .6s ease-out both; }
  .para  { margin: 0 0 ${paraGap}px; color: ${T.body}; font-size: ${bodySize}px; line-height: 1.65; font-weight: 400;
           animation: reveal .6s ease-out both; }
  .para b { color: ${T.accent}; font-weight: 700; }
  @keyframes rise   { from { opacity: 0; transform: translateY(24px); } to { opacity: 1; transform: none; } }
  @keyframes reveal { from { opacity: 0; transform: translateY(28px); filter: blur(8px); } to { opacity: 1; transform: none; filter: blur(0); } }
</style>
</head>
<body>
  <i class="deco ring" style="width:880px;height:880px;left:-300px;top:-260px;animation:drift 12s ease-in-out infinite"></i>
  <i class="deco rsq"  style="width:520px;height:520px;right:-200px;top:520px;rotate:28deg;animation:drift 10s ease-in-out infinite reverse"></i>
  <!-- ……共 5~7 个，大小、位置、周期各不相同 -->

  <section class="page leave" style="animation-delay:6.6s">   <!-- 第 1 页：装满了才翻页（这里只示意两段）；最后一页不要加 leave -->
    <h1 class="title" style="animation-delay:0s">标题第一行<br>标题第二行</h1>
    <p class="para" style="animation-delay:0.8s">第一段文字，<b>关键词</b>高亮；</p>
    <p class="para" style="animation-delay:1.6s">1、第二段……</p>
  </section>

  <section class="page">                                        <!-- 第 2 页：不重复标题，正文从顶部开始 -->
    <p class="para" style="animation-delay:7.2s">5、……</p>
  </section>
</body>
</html>`;

  return `请用 HTML + CSS 写一个「文字逐段浮现」的短视频动画页面，它会被逐帧截图渲染成 MP4 视频。

## 必须基于下面这份骨架来写
骨架已经处理好了画布、分页和动画写法，你只需要：填入整理好的标题与段落、为每个元素算好出场时间（style 里的 animation-delay）、补全 5~7 个背景装饰图形，并可以在不破坏结构的前提下做精致的细节优化（例如标题极轻的文字阴影、装饰图形的大小层次）。

\`\`\`html
${skeleton}
\`\`\`

## 结构规则（不能违反）
- 画布固定 ${W}×${H} 像素，不要用 vw / vh / 百分比宽高做响应式。
- 每一页是一个 <section class="page">，页内用普通文档流从上往下排版；不要给段落写 position: absolute / top。
- 标题、段落、页面的出场时间只写在元素自己的 style="animation-delay:…" 上（这些元素的 style 里只写 animation-delay）；不要新增 class 去改 delay，也不要改动骨架里的 .page / .title / .para / .leave 动画规则。
- 除最后一页外，每页加 class="leave"，它的 animation-delay = 本页最后一段出现完成后再停留约 1 秒的时刻；下一页第一段的 delay 比上一页 leave 的 delay 晚 0.5~0.7 秒。
- 只用 CSS @keyframes；禁止 JavaScript、<script>、transition、:hover、图片、外部链接、@import、@font-face。
- 视频总时长 ${duration} 秒：所有文字必须在第 ${lastAt} 秒前出现完毕，结尾至少完整停留 1.2 秒；背景装饰可以 infinite 慢速循环（周期 8~16 秒，幅度克制）。

## 排版容量（用来决定分页）
- 正文字号 ${bodySize}px、行高 1.65，每行约 ${charsPerLine} 个汉字（按字数估算每段占几行，序号和标点也算字）。
- 第 1 页标题下方大约能放 ${linesP1} 行正文；第 2 页起没有标题，大约能放 ${linesPn} 行（段落之间的空隙也要算进去）。
- 页数由内容多少决定，不是固定两页：先把一页装满，放不下下一段了才翻到下一页；内容一页放得下就只用一页。文字绝不能超出画布底部（底部至少留 ${bottomPad}px）。

## 节奏
- 标题 0 秒出现；第一段约 0.8 秒出现；之后相邻段落间隔约 ${gap} 秒（可按总时长微调，保证在 ${lastAt} 秒前全部出完）。

## 内容整理
- 整理成：1 个标题${title ? `（使用用户给的标题：「${clean(title)}」，太长可以在合适处用 <br> 分成两行）` : '（如果用户第一行像标题就用它，否则从内容提炼一个不超过 16 字、最好带数字的标题，可以用 <br> 分成两行）'} + 若干正文段落。
- 保留用户原意和原文措辞，只做必要的分段与标点整理，不改写、不省略。
- 每段挑 1~2 处核心名词 / 数字 / 风险点，用 <b> 包住做高亮；列表序号写成「1、」「2、」，和正文同一段落。

## 输出
只输出一个完整的 HTML 文档（以 <!doctype html> 开头），放在一个 \`\`\`html 代码块里，不要任何解释。

## 用户文字
"""
${clean(text)}
"""`;
}

/** 从模型输出中提取 HTML */
export function extractHTML(text) {
  const s = String(text || '');
  const fence = s.match(/```(?:html)?\s*([\s\S]*?)(?:```|$)/i);
  let html = fence ? fence[1] : s;
  const start = html.search(/<!doctype html|<html/i);
  if (start > 0) html = html.slice(start);
  html = html.trim();
  if (!/<html|<body|<style/i.test(html)) throw new Error('模型没有返回有效的 HTML 代码');
  return html;
}

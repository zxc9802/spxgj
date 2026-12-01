import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { store, newId } from './store.js';
import { config, dirs } from './config.js';
import * as media from './media.js';
import { h3, TERMINAL } from './h3.js';
import { videoLLM, uploadToFal, extractJSON } from './fal.js';
import {
  buildTalkPrompt,
  buildOverlayPrompt,
  OVERLAY_SYSTEM,
  normalizeOverlayResult,
  buildTranscribePrompt,
  TRANSCRIBE_SYSTEM,
  normalizeTranscript,
  suggestDuration,
  LANGS,
} from './prompts.js';
import { splitLines, checkScript, distributeLines, normalizeCuts, keepsOf, remapSubtitles } from './scriptcheck.js';
import { voiceKeyOfFile, voiceRate, recordVoiceRate } from './voices.js';
import { renderOverlayPNGs, serial } from './renderer.js';
import { TEMPLATES, getTemplate, slotsOf, coverSeconds } from '../public/shared/templates.js';
import { TALK_STYLES, DEFAULT_STYLE } from './presets.js';
import { dubVideo, prepareSpeech, validateDubbing } from './dubbing.js';
import { durationFor, normalizeSpeechSpeed, DUR_MIN, DUR_MAX, H3_AUDIO_MIN, H3_AUDIO_MAX } from '../public/shared/speech.js';

const VOICE_SAMPLE_SECONDS = 15;
const RESOLUTIONS = ['480P', '768P', '1080P', '2K', '4K'];
const RATIOS = ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
const IMAGE_ROLES = ['person', 'scene', 'style'];

const outDir = (id) => path.join(dirs.outputs, id);
const upDir = (id) => path.join(dirs.uploads, id);
const fileUrl = (id, name) => `/files/outputs/${id}/${name}`;

function emptyTexts() {
  const t = {};
  for (const tpl of TEMPLATES) t[tpl.id] = { cover: slotsOf(tpl, 'cover').map(() => ''), body: slotsOf(tpl, 'body').map(() => '') };
  return t;
}

function defaultOverlay(templateId = 'A') {
  const tpl = getTemplate(templateId);
  return {
    templateId: tpl.id,
    coverHold: tpl.coverHold || 'frame',
    texts: emptyTexts(),
    subtitles: { enabled: true, bilingual: !!tpl.bilingualDefault, items: [] },
    summary: '',
  };
}

const parseJSON = (s, fallback) => {
  try {
    return s ? JSON.parse(s) : fallback;
  } catch {
    return fallback;
  }
};

/** multer 可能按 latin1 解码文件名，这里还原成 UTF-8 */
export function fixName(name) {
  const s = String(name || '');
  if (/[^\u0000-ÿ]/.test(s)) return s;
  const u = Buffer.from(s, 'latin1').toString('utf8');
  return u.includes('�') ? s : u;
}

function moveUploads(id, files = [], prefix) {
  const dir = upDir(id);
  fs.mkdirSync(dir, { recursive: true });
  return files.map((f, i) => {
    const ext = path.extname(f.originalname || '').toLowerCase().slice(0, 8);
    const dst = path.join(dir, `${prefix}_src_${i + 1}${ext}`);
    fs.renameSync(f.path, dst);
    return { src: dst, name: fixName(f.originalname) || `${prefix}${i + 1}`, mime: f.mimetype };
  });
}

/* ------------------------------------------------------------------ */
/* 创建口播任务                                                          */
/* ------------------------------------------------------------------ */

export function createTalkJob(body, files) {
  const id = newId('t_');
  const imageRoles = parseJSON(body.imageRoles, []);
  const requestedModes = parseJSON(body.audioModes, []) || [];
  const audioModes = files.audios.map((_, i) => ['dialogue', 'bgm'].includes(requestedModes[i]) ? requestedModes[i] : 'voice');
  const h3Audio = body.h3Audio === 'true';
  const script = String(body.script || '').trim();
  const language = Object.hasOwn(LANGS, body.language) ? body.language : 'zh';
  if (files.images.length > 9 || files.audios.length > 3) throw new Error('素材数量超出限制（图片≤9、音频≤3）');
  if (!config.h3.apiKey) throw new Error('未配置 H3_API_KEY');
  if (h3Audio) {
    if (!audioModes.includes('dialogue')) {
      const reference = audioModes.indexOf('voice');
      if (reference < 0) throw new Error('H3 对口型需要上传一段对白录音');
      audioModes[reference] = 'dialogue';
    }
  } else validateDubbing(script, language, audioModes);
  const images = moveUploads(id, files.images, 'img').map((f, i) => ({
    ...f,
    role: IMAGE_ROLES.includes(imageRoles[i]) ? imageRoles[i] : i === 0 ? 'person' : 'scene',
  }));
  const audios = moveUploads(id, files.audios, 'aud').map((f, i) => ({ ...f, mode: audioModes[i] }));
  // 口播形式只用提示词控制，不上传参考视频（参考视频按秒计费）
  const style = TALK_STYLES[body.style] ? body.style : DEFAULT_STYLE;

  const ratio = RATIOS.includes(body.ratio) ? body.ratio : '9:16';
  const resolution = RESOLUTIONS.includes(body.resolution) ? body.resolution : '768P';
  // 克隆音色：按文件内容认出是哪个声音，用它的实测语速估时长；「直接用对白」时台词不是逐字念，不估
  const voiceAudio = audios.find((a) => a.mode !== 'dialogue' && a.mode !== 'bgm');
  const voiceKey = !script || audios.some((a) => a.mode === 'dialogue') ? '' : voiceAudio ? voiceKeyOfFile(voiceAudio.src) : 'default';
  const rate = voiceKey ? voiceRate(voiceKey, language)?.rate : null;
  const speechSpeed = normalizeSpeechSpeed(body.speechSpeed);
  const requestedDuration = parseInt(body.duration, 10);
  const duration = Number.isFinite(requestedDuration)
    ? Math.min(DUR_MAX, Math.max(DUR_MIN, requestedDuration)) : suggestDuration(script, language, rate, speechSpeed);

  const job = store.create({
    id,
    kind: 'talk',
    title: script ? script.replace(/\s+/g, ' ').slice(0, 40) : '口播视频',
    status: 'preparing',
    message: '正在处理素材…',
    input: {
      script,
      language,
      extra: String(body.extra || '').trim(),
      ratio,
      resolution,
      duration,
      speechSpeed,
      skillId: String(body.skillId || '').trim(),
      watermark: body.watermark === 'true',
      postDub: true,
      speechFirst: true,
      h3Audio,
      closeUp: body.closeUp !== 'false',
      matchReferenceEmotion: true,
      autoDuration: body.autoDuration === 'true' || !Number.isFinite(requestedDuration),
      promptOverride: String(body.promptOverride || '').trim(),
      style,
      images,
      audios,
      videos: [],
      voiceKey,
      voiceName: voiceAudio?.name || '',
    },
    overlay: defaultOverlay(body.templateId),
    warnings: [],
  });
  processTalk(id).catch((e) => fail(id, e));
  return job;
}

/** 「视频加花字」：上传的成片时长上限（秒） */
export const IMPORT_MAX_SECONDS = 120;
const VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|avi|3gp|flv|wmv|mpe?g|ts|mts)$/i;

/**
 * 已有视频：直接进入花字流程
 * body: script（可选，视频里说的话）、language、templateId、analyze（'false' = 不用 AI，手动填写）
 */
export async function createImportJob(body, file) {
  if (!file) throw new Error('请上传视频文件');
  if (!/^video\//.test(file.mimetype || '') && !VIDEO_EXT.test(file.originalname || '')) {
    fs.rmSync(file.path, { force: true });
    throw new Error('请上传视频文件（MP4、MOV 等）');
  }
  const id = newId('t_');
  const [src] = moveUploads(id, [file], 'import');
  const script = String(body.script || '').trim().slice(0, 3000);
  const language = LANGS[body.language] ? body.language : 'zh';
  const useAI = body.analyze !== 'false';
  const job = store.create({
    id,
    kind: 'talk',
    imported: true,
    title: script.replace(/\s+/g, ' ').slice(0, 40) || src.name.replace(/\.[^.]+$/, ''),
    status: 'downloading',
    message: '正在导入视频…',
    input: { script, language, useAI, fileName: src.name, images: [], audios: [], videos: [] },
    overlay: defaultOverlay(body.templateId),
    warnings: [],
  });
  (async () => {
    const p = await media.probe(src.src).catch(() => {
      throw new Error('无法识别这个视频文件，请换成 MP4 或 MOV');
    });
    if (!p.hasVideo) throw new Error('文件里没有视频轨');
    if (p.duration > IMPORT_MAX_SECONDS + 0.5) throw new Error(`视频有 ${Math.round(p.duration)} 秒，请控制在 ${IMPORT_MAX_SECONDS / 60} 分钟以内`);
    await finalizeVideo(id, src.src, p);
    if (useAI) await analyze(id);
    else manualStart(id);
  })().catch((e) => fail(id, e));
  return job;
}

/** 不用 AI：花字留空手动填；给了文案就按字数把字幕铺满全片，时间可再微调 */
function manualStart(id) {
  const job = store.get(id);
  const { script, language } = job.input;
  const lines = script ? splitLines(script, language) : [];
  const items = lines.length ? distributeLines(lines, [], job.video.duration, language) : [];
  const overlay = job.overlay || defaultOverlay();
  store.update(id, { status: 'ready', message: '', overlay: { ...overlay, subtitles: { ...overlay.subtitles, items } } });
}

function fail(id, e) {
  console.error(`[talk ${id}]`, e);
  store.update(id, { status: 'failed', error: e?.message || String(e), message: '' });
}

/* ------------------------------------------------------------------ */
/* 预处理 + 提交 H3                                                      */
/* ------------------------------------------------------------------ */

async function processTalk(id) {
  const job = store.get(id);
  const inp = job.input;
  const dir = upDir(id);
  const warnings = [...(job.warnings || [])];

  // 图片
  for (let i = 0; i < inp.images.length; i++) {
    const img = inp.images[i];
    const dst = path.join(dir, `img_${i + 1}.jpg`);
    try {
      const p = await media.prepImage(img.src, dst);
      Object.assign(img, { file: dst, mime: 'image/jpeg', width: p.width, height: p.height });
    } catch (e) {
      throw new Error(`图片「${img.name}」无法处理：${e.message.slice(0, 120)}`);
    }
  }

  inp.videos = [];

  const hasDialogue = inp.audios.some((a) => a.mode === 'dialogue');
  const speaker = hasDialogue ? null : inp.audios.find((a) => a.mode === 'voice');
  for (const a of inp.audios) {
    if (a.mode === 'voice' && a !== speaker) continue;
    const p = await media.probe(a.src);
    if (!p.hasAudio) throw new Error(`「${a.name}」里没有音频`);
    if (a === speaker) {
      if (p.audioDuration < 2) throw new Error(`参考音色「${a.name}」至少需要 2 秒`);
      if (p.audioDuration > VOICE_SAMPLE_SECONDS) warnings.push(`参考音色「${a.name}」使用前 ${VOICE_SAMPLE_SECONDS} 秒`);
      const dst = path.join(dir, 'speaker.mp3');
      await media.prepAudio(a.src, dst, { duration: Math.min(p.audioDuration, VOICE_SAMPLE_SECONDS) });
      Object.assign(a, { file: dst, mime: 'audio/mpeg' });
    }
  }
  store.update(id, { input: inp, warnings });
  await submitTimedTalk(id);
}

async function submitTimedTalk(id) {
  const job = store.get(id);
  const inp = job.input;
  const warnings = [...job.warnings];
  const speech = (!inp.speechDuration || inp.h3Audio) ? await prepareTalkSpeech(job) : null;
  if (!inp.speechDuration) {
    if (speech.duration > DUR_MAX) {
      throw new Error(`实际配音 ${speech.duration.toFixed(1)} 秒，超过 H3 单条画面的 ${DUR_MAX} 秒上限。请缩短文案或分段生成`);
    }
    const recommended = durationFor(speech.duration);
    if (!inp.autoDuration && inp.duration < recommended) {
      warnings.push(`实际配音 ${speech.duration.toFixed(1)} 秒，静音画面由 ${inp.duration} 秒延长到 ${recommended} 秒`);
    }
    inp.duration = inp.autoDuration ? recommended : Math.max(inp.duration, recommended);
    inp.speechDuration = speech.duration;
  }

  const prompt = buildTalkPrompt({
    style: inp.style || DEFAULT_STYLE,
    styleScene: TALK_STYLES[inp.style]?.defaultScene || '',
    extra: inp.extra,
    ratio: inp.ratio,
    images: inp.images,
    promptOverride: inp.promptOverride,
    h3Audio: inp.h3Audio,
    closeUp: inp.closeUp,
  });
  store.update(id, { status: 'submitting', dubStage: undefined,
    message: `配音 ${inp.speechDuration.toFixed(1)} 秒，正在提交 ${inp.duration} 秒静音画面…`, input: inp, prompt, warnings });
  store.flush();

  // 素材地址：总量小用 Data URL，过大则上传到 fal 存储取公网地址
  const reference = inp.h3Audio ? { file: speech.file, mime: 'audio/wav' } : null;
  const totalBytes = inp.images.reduce((s, f) => s + fs.statSync(f.file).size, reference ? fs.statSync(reference.file).size : 0);
  const useUpload = totalBytes * 1.37 > 60 * 1024 * 1024;
  const urlOf = async (f) => (useUpload ? uploadToFal(f.file, f.mime) : media.fileToDataUrl(f.file, f.mime));

  const content = [{ type: 'text', text: prompt }];
  for (const f of inp.images) content.push({ type: 'image_url', role: 'reference_image', image_url: { url: await urlOf(f) } });
  if (reference) content.push({ type: 'audio_url', role: 'reference_audio', audio_url: { url: await urlOf(reference) } });

  const body = {
    model: config.h3.model,
    content,
    resolution: inp.resolution,
    duration: inp.duration,
    ratio: inp.ratio,
    use_context_ir: true,
    mute_audio: true,
    aigc_watermark: !!inp.watermark,
  };
  if (inp.skillId) body.skill_id = inp.skillId;

  const r = await h3.createTask(body, id);
  const taskId = r?.task_id || r?.task?.id;
  if (!taskId) throw new Error(`H3 未返回 task_id：${JSON.stringify(r).slice(0, 200)}`);
  store.update(id, {
    status: 'generating',
    taskId,
    message: '任务已提交，等待审核…',
    h3: { status: 'moderating', eta: -1, submittedAt: Date.now() },
  });
}

async function prepareTalkSpeech(job) {
  if (!job.input.speechDuration) {
    store.update(job.id, { status: 'dubbing', dubStage: 'dubbing',
      message: job.input.h3Audio ? '正在测量上传对白时长…' : '正在准备配音，随后按实测时长生成画面…' });
    store.flush();
  }
  const speech = await prepareSpeech(job.input, upDir(job.id));
  if (job.input.h3Audio && (speech.duration < H3_AUDIO_MIN || speech.duration > H3_AUDIO_MAX)) {
    throw new Error(`实际对白 ${speech.duration.toFixed(2)} 秒，H3 对口型只接收 ${H3_AUDIO_MIN}–${H3_AUDIO_MAX} 秒的录音`);
  }
  return speech;
}

/* ------------------------------------------------------------------ */
/* 轮询                                                                 */
/* ------------------------------------------------------------------ */

const H3_STAGE_TEXT = {
  scheduled: '预约任务待开始',
  moderating: '内容审核中',
  queued: '排队中',
  running: '视频生成中',
};

const polling = new Set();
async function pollOne(job) {
  if (polling.has(job.id)) return;
  polling.add(job.id);
  try {
    const task = await h3.getTask(job.taskId);
    const st = task?.status;
    const h3Info = {
      ...(job.h3 || {}),
      status: st,
      eta: task?.estimated_remaining_seconds ?? -1,
      resolution: task?.resolution,
      usage: task?.usage,
      updatedAt: Date.now(),
    };
    if (!TERMINAL.has(st)) {
      store.update(job.id, { h3: h3Info, pollErrors: 0, message: H3_STAGE_TEXT[st] || `状态：${st}` });
      return;
    }
    if (st === 'succeeded') {
      const url = task?.content?.url;
      if (!url) throw new Error('任务成功但没有返回视频地址');
      store.update(job.id, { h3: h3Info, status: 'downloading', message: '正在下载生成的视频…', sourceUrl: url });
      await downloadAndContinue(job.id, url);
    } else if (st === 'cancelled') {
      store.update(job.id, { h3: h3Info, status: 'cancelled', message: '任务已取消' });
    } else {
      const msg = task?.error?.message || (st === 'blocked' ? '内容未通过审核' : '生成失败');
      store.update(job.id, { h3: h3Info, status: 'failed', error: st === 'blocked' ? `未通过内容审核：${msg}` : msg });
    }
  } catch (e) {
    const n = (job.pollErrors || 0) + 1;
    store.update(job.id, { pollErrors: n, message: `查询状态失败，自动重试中（${n}）：${e.message.slice(0, 120)}` });
  } finally {
    polling.delete(job.id);
  }
}

export function startPoller() {
  setInterval(() => {
    for (const j of store.list('talk')) {
      if (j.status === 'generating' && j.taskId) pollOne(j);
    }
  }, 5000);
}

async function downloadAndContinue(id, url) {
  try {
    const dir = outDir(id);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, 'h3_source.mp4');
    const job = store.get(id);
    if (!job.input?.postDub || !fs.existsSync(tmp)) {
      const res = await fetch(url, { signal: AbortSignal.timeout(10 * 60 * 1000) });
      if (!res.ok || !res.body) throw new Error(`下载失败 HTTP ${res.status}`);
      await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(`${tmp}.part`));
      fs.renameSync(`${tmp}.part`, tmp);
    }
    const src = job.input?.postDub ? await dubVideo({
      input: job.input, video: tmp, dir: upDir(id),
      onStage: (status, message) => store.update(id, { status, dubStage: status, message }),
    }) : tmp;
    await finalizeVideo(id, src, await media.probe(src));
    if (job.input?.h3Audio && !config.fal.key) store.update(id, { status: 'ready', message: '' });
    else await analyze(id);
  } catch (e) {
    const stage = { dubbing: '生成配音', lipsync: '对口型' }[store.get(id)?.status] || '视频下载 / 处理';
    fail(id, new Error(`${stage}失败：${e.message}`));
  }
}

/** 落盘为 raw.mp4（必要时转码），生成封面缩略图 */
async function finalizeVideo(id, src, p) {
  const dir = outDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const raw = path.join(dir, 'raw.mp4');
  const okCodec = p.vcodec === 'h264' && /yuv420p/.test(p.pixFmt) && /mp4|mov/.test(p.format) && (!p.hasAudio || p.acodec === 'aac');
  if (okCodec) fs.copyFileSync(src, raw);
  else await media.normalizeVideo(src, raw);
  const info = await media.probe(raw);
  const thumb = path.join(dir, 'thumb.jpg');
  await media.thumbnail(raw, thumb, 0);
  store.update(id, {
    video: {
      url: fileUrl(id, 'raw.mp4'),
      thumb: fileUrl(id, 'thumb.jpg'),
      width: info.width,
      height: info.height,
      duration: info.duration,
      fps: info.fps,
      hasAudio: info.hasAudio,
    },
  });
}

/* ------------------------------------------------------------------ */
/* Gemini 读视频 → 花字                                                 */
/* ------------------------------------------------------------------ */

/** 台词是逐字念文案的（有文案、没用「直接用对白」） */
function isVerbatim(job) {
  return !!job.input?.script && !(job.input?.audios || []).some((a) => a.mode === 'dialogue');
}

/** 原片（剪辑前）的文件和信息 */
const untrimmedPath = (id) => path.join(outDir(id), 'untrimmed.mp4');
function sourceFile(id) {
  const u = untrimmedPath(id);
  return fs.existsSync(u) ? u : path.join(outDir(id), 'raw.mp4');
}
const sourceInfo = (job) => job.edit?.source || job.video;

async function twice(fn) {
  let last;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await fn(attempt);
    } catch (e) {
      last = e;
    }
  }
  throw last || new Error('AI 没有返回结果');
}

export async function analyze(id) {
  const job = store.get(id);
  if (!job?.video) throw new Error('视频还没有准备好');
  const prevStatus = job.final ? 'done' : 'ready';
  store.update(id, { status: 'analyzing', message: 'Gemini 正在观看视频，提炼花字与字幕…', analysisError: '', editError: '' });
  try {
    const proxy = path.join(outDir(id), 'proxy.mp4');
    if (!fs.existsSync(proxy)) await media.makeAnalysisProxy(sourceFile(id), proxy);
    const size = fs.statSync(proxy).size;
    const videoUrl = size < 7 * 1024 * 1024 ? media.fileToDataUrl(proxy, 'video/mp4') : await uploadToFal(proxy, 'video/mp4');

    const inp = job.input || {};
    const duration = sourceInfo(job).duration;
    const language = inp.language || 'zh';
    const lines = isVerbatim(job) ? splitLines(inp.script, language) : [];
    const prompt = buildOverlayPrompt({ script: inp.script, duration, lines: lines.map((l) => l.text), language, imported: !!job.imported });

    // 花字 + 翻译 和 逐字听写 并行；听写时不给 Gemini 看文案，免得它照着文案「纠正」
    const [overlay, transcript] = await Promise.all([
      twice(async (a) => normalizeOverlayResult(extractJSON(await videoLLM({ prompt, system: OVERLAY_SYSTEM, videoUrl, temperature: a ? 0.3 : 0.6 })), duration, lines.length)),
      lines.length
        ? twice(async (a) => {
            const text = await videoLLM({ prompt: buildTranscribePrompt({ duration, language }), system: TRANSCRIBE_SYSTEM, videoUrl, temperature: a ? 0.3 : 0.1 });
            const segs = normalizeTranscript(extractJSON(text), duration);
            if (!segs.length) throw new Error('没有听到说话');
            return segs;
          }).catch((e) => ({ error: e.message }))
        : null,
    ]);
    await applyAnalysis(id, { overlay, transcript, lines });
    store.update(id, { status: store.get(id).final ? 'done' : 'ready', message: '' });
  } catch (e) {
    console.error(`[analyze ${id}]`, e);
    store.update(id, { status: store.get(id)?.final ? 'done' : prevStatus, message: '', analysisError: `AI 识别失败：${e.message}（可手动填写花字）` });
  }
}

/**
 * 把 AI 结果落到任务上：花字、校对结果、字幕；结尾多出的话自动剪掉
 * transcript：听写句子数组，或 { error }，或 null（没有逐字文案）
 * 单独导出，方便不调用 Gemini 时测试
 */
export async function applyAnalysis(id, { overlay, transcript, lines = [] }) {
  const job = store.get(id);
  const inp = job.input || {};
  const lang = inp.language || 'zh';
  const duration = sourceInfo(job).duration;
  let subtitles = overlay.subtitles;
  let check = null;
  let cutIds = [];

  if (lines.length) {
    if (Array.isArray(transcript) && transcript.length) {
      const r = checkScript({ script: inp.script, lang, segments: transcript, duration, lines, trans: overlay.lines });
      check = r.check;
      subtitles = r.subtitles;
      if (!job.imported) {
        if (!inp.postDub) cutIds = r.autoCutIds;
        if (inp.voiceKey && check.rate) {
          recordVoiceRate({ key: inp.voiceKey, lang, rate: check.rate / normalizeSpeechSpeed(inp.speechSpeed), jobId: id, name: inp.voiceName });
        }
      }
    } else {
      subtitles = distributeLines(lines, overlay.lines, duration, lang);
      check = { status: 'failed', error: transcript?.error || '听写失败', extras: [], diff: [], at: Date.now() };
    }
  }

  const cur = store.get(id).overlay || defaultOverlay();
  store.update(id, { check, overlay: { ...cur, texts: overlay.templates, summary: overlay.summary } });
  if (cutIds.length) store.update(id, { message: '正在剪掉结尾多出的话…' });
  // 字幕是按原片时间算的，交给 setCuts 换算到剪后的时间
  await setCuts(id, cutIds, { subtitles });
}

/* ------------------------------------------------------------------ */
/* 剪辑：剪掉校对出来的多余台词                                          */
/* ------------------------------------------------------------------ */

/**
 * ids：要剪掉的 check.extras 的 id（'head' / 'x1'… / 'tail'）
 * subtitles：传入时视为原片时间的新字幕；不传则把现有字幕从旧剪辑换算到新剪辑
 */
export async function setCuts(id, ids, { subtitles } = {}) {
  const job = store.get(id);
  const dir = outDir(id);
  const raw = path.join(dir, 'raw.mp4');
  const untrimmed = untrimmedPath(id);
  const src = sourceInfo(job);
  const D = src.duration;
  const extras = job.check?.extras || [];
  const valid = [...new Set(ids || [])].filter((x) => extras.some((e) => e.id === x));
  const cuts = normalizeCuts(
    valid.map((x) => extras.find((e) => e.id === x).cut),
    D
  );
  const oldCuts = job.edit?.cuts || [];
  const oldKeeps = keepsOf(oldCuts, D);
  const keeps = keepsOf(cuts, D);
  if (keeps.reduce((s, [a, b]) => s + b - a, 0) < 1) throw new Error('剪完不到 1 秒，不能这样剪');

  let video = job.video;
  const changed = JSON.stringify(oldCuts) !== JSON.stringify(cuts) || (cuts.length && !fs.existsSync(untrimmed));
  if (changed) {
    // 第一次剪：把原片留作 untrimmed.mp4，之后每次都从原片重新剪，随时可以恢复
    if (!fs.existsSync(untrimmed)) fs.renameSync(raw, untrimmed);
    const tmp = path.join(dir, 'raw.tmp.mp4');
    if (cuts.length) await serial(() => media.cutVideo({ src: untrimmed, keeps, out: tmp, hasAudio: src.hasAudio, total: D }));
    else fs.copyFileSync(untrimmed, tmp);
    fs.renameSync(tmp, raw);
    const info = await media.probe(raw);
    await media.thumbnail(raw, path.join(dir, 'thumb.jpg'), 0);
    const v = Date.now().toString(36);
    video = {
      ...job.video,
      url: `${fileUrl(id, 'raw.mp4')}?v=${v}`,
      thumb: `${fileUrl(id, 'thumb.jpg')}?v=${v}`,
      duration: info.duration,
      hasAudio: info.hasAudio,
    };
  }

  const cur = store.get(id);
  const items = subtitles ? remapSubtitles(subtitles, [[0, D]], keeps) : remapSubtitles(cur.overlay?.subtitles?.items || [], oldKeeps, keeps);
  const overlay = cur.overlay || defaultOverlay();
  store.update(id, {
    video,
    edit: {
      source: { duration: D, width: src.width, height: src.height, fps: src.fps, hasAudio: src.hasAudio },
      cuts,
      cutIds: valid,
      keeps,
    },
    overlay: { ...overlay, subtitles: { ...overlay.subtitles, items } },
    ...(changed && cur.final ? { final: null } : {}),
  });
}

/** 编辑器里点「剪掉 / 恢复」 */
export function userSetCuts(id, ids) {
  const job = store.get(id);
  if (!job?.check?.extras?.length) throw new Error('这个视频没有需要剪的内容');
  if (!Array.isArray(ids)) throw new Error('参数错误');
  const prevStatus = job.final ? 'done' : 'ready';
  store.update(id, { status: 'cutting', message: '正在剪辑视频…', editError: '' });
  setCuts(id, ids)
    .then(() => store.update(id, { status: store.get(id).final ? 'done' : 'ready', message: '' }))
    .catch((e) => {
      console.error(`[cut ${id}]`, e);
      store.update(id, { status: prevStatus, message: '', editError: `剪辑失败：${e.message}` });
    });
  return store.get(id);
}

/** 剪辑中途被打断：raw.mp4 不在了就用原片顶上 */
function repairVideo(id) {
  const job = store.get(id);
  const raw = path.join(outDir(id), 'raw.mp4');
  const untrimmed = untrimmedPath(id);
  if (fs.existsSync(raw) || !fs.existsSync(untrimmed)) return false;
  fs.copyFileSync(untrimmed, raw);
  const src = sourceInfo(job);
  const full = [[0, src.duration]];
  const items = remapSubtitles(job.overlay?.subtitles?.items || [], keepsOf(job.edit?.cuts || [], src.duration), full);
  store.update(id, {
    video: { ...job.video, url: `${fileUrl(id, 'raw.mp4')}?v=${Date.now().toString(36)}`, duration: src.duration },
    edit: { ...(job.edit || {}), source: src, cuts: [], cutIds: [], keeps: full },
    overlay: { ...job.overlay, subtitles: { ...job.overlay.subtitles, items } },
  });
  return true;
}

/* ------------------------------------------------------------------ */
/* 合成花字                                                             */
/* ------------------------------------------------------------------ */

const COVER_HOLDS = ['frame', '0.5', '1', '1.5', '3'];

export function sanitizeOverlay(o, prev) {
  const base = prev || defaultOverlay();
  const tpl = getTemplate(o?.templateId || base.templateId);
  const texts = { ...base.texts };
  for (const t of TEMPLATES) {
    const src = o?.texts?.[t.id];
    if (!src) continue;
    texts[t.id] = {
      cover: slotsOf(t, 'cover').map((_, i) => String(src.cover?.[i] ?? '').slice(0, 60)),
      body: slotsOf(t, 'body').map((_, i) => String(src.body?.[i] ?? '').slice(0, 60)),
    };
  }
  const items = Array.isArray(o?.subtitles?.items) ? o.subtitles.items : base.subtitles.items;
  return {
    templateId: tpl.id,
    coverHold: COVER_HOLDS.includes(String(o?.coverHold)) ? String(o.coverHold) : base.coverHold,
    texts,
    summary: base.summary,
    subtitles: {
      enabled: o?.subtitles?.enabled ?? base.subtitles.enabled,
      bilingual: o?.subtitles?.bilingual ?? base.subtitles.bilingual,
      items: items
        .map((s) => ({ start: Number(s.start) || 0, end: Number(s.end) || 0, text: String(s.text || '').slice(0, 80), trans: String(s.trans || '').slice(0, 160) }))
        .filter((s) => s.end > s.start)
        .sort((a, b) => a.start - b.start),
    },
  };
}

async function writeFinalThumb(id, name) {
  const dir = outDir(id);
  const thumb = path.basename(name, '.mp4') + '.jpg';
  await media.thumbnail(path.join(dir, name), path.join(dir, thumb));
  return thumb;
}

/** 给已有成品补截首帧，无需重新合成视频。 */
export async function ensureFinalThumb(id) {
  await serial(async () => {
    const job = store.get(id);
    const final = job?.final;
    if (job?.status !== 'done' || !final?.url || final.thumb) return;
    const thumb = await writeFinalThumb(id, path.basename(final.url));
    if (store.get(id)?.final === final) {
      store.update(id, { final: { ...final, thumb: fileUrl(id, thumb) } });
    }
  }).catch((e) => console.warn(`[final thumb ${id}] ${e.message}`));
}

export async function compose(id) {
  const job = store.get(id);
  if (!job?.video) throw new Error('视频还没有准备好');
  const prevStatus = job.final ? 'done' : 'ready';
  store.update(id, { status: 'composing', message: '正在渲染花字图层…', composeError: '' });
  try {
    const { width, height, fps, hasAudio } = job.video;
    const ov = job.overlay;
    const tpl = getTemplate(ov.templateId);
    const texts = ov.texts[tpl.id] || { cover: [], body: [] };
    const coverEnd = tpl.cover ? +coverSeconds(ov.coverHold, fps).toFixed(4) : 0;
    const coverLines = tpl.coverFromBody ? texts.body : texts.cover;
    const afterCover = tpl.coverFromBody ? 'gt(n,0)' : `gte(t,${coverEnd})`;

    const dir = path.join(outDir(id), 'layers');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });

    const layers = [];
    const specs = [];
    if ((tpl.cover || tpl.coverFromBody) && coverLines.some((s) => s.trim())) {
      const file = path.join(dir, 'cover.png');
      specs.push({ file, spec: { templateId: tpl.id, kind: 'cover', lines: coverLines } });
      layers.push({ png: file, enable: tpl.coverFromBody ? 'eq(n,0)' : `lt(t,${coverEnd})` });
    }
    if (texts.body.some((s) => s.trim())) {
      const file = path.join(dir, 'body.png');
      specs.push({ file, spec: { templateId: tpl.id, kind: 'body', lines: texts.body } });
      // bodyOnCover：正片标题从第一帧起就显示（封面期间叠在全屏大字上方）
      layers.push({ png: file, enable: tpl.bodyOnCover ? 'gte(t,0)' : afterCover });
    }
    if (ov.subtitles?.enabled) {
      ov.subtitles.items.forEach((s, i) => {
        const start = Math.max(s.start, coverEnd);
        if (!s.text.trim() || s.end <= start) return;
        const file = path.join(dir, `sub_${String(i).padStart(3, '0')}.png`);
        specs.push({ file, spec: { templateId: tpl.id, kind: 'subtitle', subtitle: s, bilingual: ov.subtitles.bilingual } });
        const timing = `gte(t,${start.toFixed(3)})*lt(t,${s.end.toFixed(3)})`;
        layers.push({ png: file, enable: tpl.coverFromBody ? `${afterCover}*${timing}` : timing });
      });
    }
    if (!layers.length) throw new Error('还没有任何花字内容');

    await serial(() => renderOverlayPNGs({ width, height, layers: specs }));
    store.update(id, { message: '正在合成视频…' });

    const name = `final_${Date.now().toString(36)}.mp4`;
    const out = path.join(outDir(id), name);
    const thumb = await serial(async () => {
      await media.composeOverlays({ src: path.join(outDir(id), 'raw.mp4'), layers, out, hasAudio });
      return writeFinalThumb(id, name);
    });
    for (const f of fs.readdirSync(outDir(id))) {
      if (f.startsWith('final_') && f !== name && f !== thumb) fs.rmSync(path.join(outDir(id), f), { force: true });
    }
    store.update(id, { status: 'done', message: '', final: { url: fileUrl(id, name), thumb: fileUrl(id, thumb), at: Date.now() } });
  } catch (e) {
    console.error(`[compose ${id}]`, e);
    store.update(id, { status: prevStatus, message: '', composeError: `合成失败：${e.message}` });
  }
}

/* ------------------------------------------------------------------ */
/* 取消 / 删除 / 恢复                                                    */
/* ------------------------------------------------------------------ */

export async function cancelTalk(id) {
  const job = store.get(id);
  if (!job) throw new Error('任务不存在');
  if (job.status !== 'generating' || !job.taskId) throw new Error('当前状态无法取消');
  const r = await h3.cancelTask(job.taskId);
  if (r?.status === 'succeeded') {
    store.update(id, { message: '已跳过超分，正在交付原生 768P 视频…' });
  } else {
    store.update(id, { status: 'cancelled', message: '任务已取消' });
  }
  return store.get(id);
}

export function removeTalkFiles(id) {
  fs.rmSync(outDir(id), { recursive: true, force: true });
  fs.rmSync(upDir(id), { recursive: true, force: true });
}

/** 服务重启后恢复中断的任务 */
export function recoverTalkJobs() {
  for (const j of store.list('talk')) {
    if (j.video) repairVideo(j.id);
    if (j.status === 'cutting') {
      store.update(j.id, { status: j.final ? 'done' : 'ready', editError: '服务重启导致剪辑中断，请重新操作' });
    } else if (j.input?.speechFirst && !j.taskId && ['dubbing', 'submitting'].includes(j.status)) {
      submitTimedTalk(j.id).catch((e) => fail(j.id, e));
    } else if (['preparing', 'submitting'].includes(j.status)) {
      store.update(j.id, { status: 'failed', error: '服务重启导致任务中断，请重新提交' });
    } else if (j.status === 'downloading') {
      if (j.taskId) store.update(j.id, { status: 'generating' });
      else store.update(j.id, { status: 'failed', error: '服务重启导致导入中断，请重新导入' });
    } else if (['dubbing', 'lipsync'].includes(j.status)) {
      downloadAndContinue(j.id, j.sourceUrl).catch(() => {});
    } else if (j.status === 'analyzing') {
      store.update(j.id, { status: j.final ? 'done' : 'ready' });
      analyze(j.id).catch(() => {});
    } else if (j.status === 'composing') {
      store.update(j.id, { status: j.final ? 'done' : 'ready', composeError: '服务重启导致合成中断，请重新合成' });
    }
  }
}

export function previewPrompt(body) {
  const style = TALK_STYLES[body.style] ? body.style : DEFAULT_STYLE;
  return buildTalkPrompt({
    style,
    styleScene: TALK_STYLES[style].defaultScene,
    extra: body.extra,
    ratio: body.ratio,
    images: parseJSON(body.imageRoles, []).map((role) => ({ role })),
    h3Audio: body.h3Audio === 'true' || body.h3Audio === true,
    closeUp: body.closeUp !== 'false' && body.closeUp !== false,
  });
}

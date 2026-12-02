import fs from 'node:fs';
import { fal } from '@fal-ai/client';
import { config } from './config.js';

fal.config({ credentials: config.fal.key });

function ensureKey() {
  if (!config.fal.key) throw new Error('未配置 FAL_KEY');
}

function describeFalError(e) {
  const detail = e?.body?.detail;
  if (Array.isArray(detail)) return detail.map((d) => d.msg).join('；');
  if (typeof detail === 'string') return detail;
  return e?.message || String(e);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 网络层错误（连接超时、重置、DNS）可以重试 */
function isTransient(e) {
  const s = `${e?.cause?.code || ''} ${e?.code || ''} ${e?.message || ''} ${e?.status || ''}`;
  return /UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|fetch failed|socket hang up|\b(429|502|503|504)\b/i.test(s);
}

async function withRetry(fn, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn(i);
    } catch (e) {
      last = e;
      if (!isTransient(e) || i === tries - 1) break;
      await sleep(1500 * (i + 1));
    }
  }
  throw last;
}

async function falRun(endpoint, input) {
  ensureKey();
  try {
    const r = await withRetry(() => fal.subscribe(endpoint, { input, logs: false }));
    return r.data;
  } catch (e) {
    throw new Error(`fal 调用失败（${endpoint}）：${describeFalError(e)}`);
  }
}

/** 有计费的口播步骤：只提交一次，重启后继续查询原请求。 */
export async function queuedDubModel(endpoint, receipt, makeInput) {
  ensureKey();
  let requestId = fs.existsSync(receipt) && fs.readFileSync(receipt, 'utf8').trim();
  if (!requestId) {
    const input = await makeInput();
    fs.writeFileSync(receipt, 'submitting', { flag: 'wx' });
    const response = await fetch(`https://queue.fal.run/${endpoint}`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000),
      headers: { Authorization: `Key ${config.fal.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!response.ok) throw new Error(`${endpoint} 提交失败（HTTP ${response.status}）`);
    requestId = (await response.json()).request_id;
    if (typeof requestId !== 'string' || !requestId) throw new Error(`${endpoint} 未返回任务号`);
    fs.writeFileSync(`${receipt}.tmp`, requestId);
    fs.renameSync(`${receipt}.tmp`, receipt);
  }
  if (requestId === 'submitting') throw new Error(`${endpoint} 上一次提交结果不明，请核对 fal 任务后再重新生成`);
  try {
    await fal.queue.subscribeToStatus(endpoint, { requestId, mode: 'polling', pollInterval: 3000, timeout: 60 * 60_000 });
    return (await fal.queue.result(endpoint, { requestId })).data;
  } catch (e) {
    throw new Error(`${endpoint} 处理失败：${describeFalError(e)}`);
  }
}

/** 上传本地文件到 fal 存储，返回公网 URL */
export async function uploadToFal(file, mime) {
  ensureKey();
  const blob = new Blob([fs.readFileSync(file)], { type: mime });
  return fal.storage.upload(blob);
}

/** Gemini 读视频 */
export async function videoLLM({ prompt, system, videoUrl, maxTokens = 6000, temperature = 0.5 }) {
  const d = await falRun('openrouter/router/video', {
    model: config.fal.visionModel,
    prompt,
    system_prompt: system,
    video_urls: [videoUrl],
    reasoning: true,
    max_tokens: maxTokens,
    temperature,
  });
  if (d?.error) throw new Error(`Gemini 返回错误：${d.error}`);
  return d?.output || '';
}

const SPEECH_LANGUAGES = { zh: 'zho', yue: 'yue', en: 'eng', ms: 'msa' };

/** 对实际音轨逐词听写，返回开口和说完的秒数。 */
export async function transcribeAudio(file, language) {
  const languageCode = SPEECH_LANGUAGES[language];
  const audioUrl = await uploadToFal(file, 'audio/wav');
  const d = await falRun('fal-ai/elevenlabs/speech-to-text/scribe-v2', {
    audio_url: audioUrl,
    ...(languageCode && { language_code: languageCode }),
    diarize: false,
    tag_audio_events: false,
  });
  if (!Array.isArray(d?.words)) throw new Error('听写未返回词级时间');
  return {
    words: d.words.filter((w) => w?.type === 'word' && typeof w.text === 'string' && Number.isFinite(w.start) && Number.isFinite(w.end)),
    language: Object.keys(SPEECH_LANGUAGES).find((lang) => lang === d.language_code || SPEECH_LANGUAGES[lang] === d.language_code) || (d.language_code ? 'en' : language),
  };
}

/** 文本 LLM（非流式） */
export async function textLLM({ prompt, system, model = config.fal.codeModel, maxTokens = 4000, temperature = 0.7 }) {
  const d = await falRun('openrouter/router', {
    model,
    prompt,
    system_prompt: system,
    max_tokens: maxTokens,
    temperature,
  });
  if (d?.error) throw new Error(`模型返回错误：${d.error}`);
  return d?.output || '';
}

/**
 * 流式对话（OpenAI 兼容接口），逐块产出 {type:'reasoning'|'content', text}
 */
export async function* streamChat({ messages, model = config.fal.codeModel, maxTokens = 12000, temperature = 0.7, reasoning = false, signal }) {
  ensureKey();
  let res;
  const body = { model, messages, stream: true, max_tokens: maxTokens, temperature };
  // DeepSeek 开启推理时容易把 token 全花在思考上，写代码场景默认关闭
  if (reasoning === false) body.reasoning = { enabled: false };
  else if (typeof reasoning === 'string') body.reasoning = { effort: reasoning };
  try {
    res = await withRetry(async () => {
      const r = await fetch('https://fal.run/openrouter/router/openai/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Key ${config.fal.key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
      if (!r.ok || !r.body) {
        const t = await r.text().catch(() => '');
        const err = new Error(`fal 流式接口错误（${r.status}）：${t.slice(0, 300)}`);
        err.status = r.status;
        throw err;
      }
      return r;
    }, 4);
  } catch (e) {
    if (e.status) throw e;
    throw new Error(`无法连接 fal：${e?.cause?.code || e.message}`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return;
      let j;
      try {
        j = JSON.parse(data);
      } catch {
        continue;
      }
      if (j.error) throw new Error(`模型错误：${j.error.message || JSON.stringify(j.error)}`);
      const delta = j.choices?.[0]?.delta || {};
      if (delta.reasoning) yield { type: 'reasoning', text: delta.reasoning };
      if (delta.content) yield { type: 'content', text: delta.content };
    }
  }
}

/** 从模型输出里提取 JSON */
export function extractJSON(text) {
  let s = String(text || '').trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('模型没有返回 JSON');
  const body = s.slice(start, end + 1);
  try {
    return JSON.parse(body);
  } catch {
    // 去掉尾随逗号后再试
    return JSON.parse(body.replace(/,\s*([}\]])/g, '$1'));
  }
}

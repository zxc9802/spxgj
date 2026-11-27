import { config } from './config.js';

/**
 * MiniMax H3 视频任务 API 客户端（优云智算 compshare）
 * 文档：https://www.compshare.cn/docs/minimax-h3/api/minimax-h3-video-api
 */

export const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'blocked']);

export class H3Error extends Error {
  constructor(message, { status, code, raw } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.raw = raw;
  }
}

async function call(method, path, { body, headers = {}, timeout = 60000 } = {}) {
  if (!config.h3.apiKey) throw new H3Error('未配置 H3_API_KEY');
  const url = config.h3.baseUrl + path;
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${config.h3.apiKey}`,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout),
    });
  } catch (e) {
    const reason = e?.cause?.code || e?.cause?.message || e.message;
    throw new H3Error(`无法连接 MiniMax H3 服务（${config.h3.baseUrl}）：${reason}`, { code: 'network' });
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  // 两种错误格式：标准 {type:'error', error:{message}} 与下游 {RetCode, Message}
  if (!res.ok || data?.type === 'error' || (data && typeof data.RetCode === 'number' && data.RetCode !== 0)) {
    const msg =
      data?.error?.message ||
      (typeof data?.error === 'string' ? data.error : '') ||
      data?.Message ||
      text?.slice(0, 300) ||
      `HTTP ${res.status}`;
    throw new H3Error(`H3 接口错误（${res.status}）：${msg}`, { status: res.status, code: data?.RetCode, raw: data });
  }
  return data;
}

export const h3 = {
  createTask(body, idempotencyKey) {
    return call('POST', '/minimax/v2/video_generation', {
      body,
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey.slice(0, 128) } : {},
      timeout: 180000,
    });
  },
  async getTask(taskId) {
    const d = await call('GET', `/minimax/v2/query/video_generation/${encodeURIComponent(taskId)}`);
    return d?.task || d;
  },
  cancelTask(taskId) {
    return call('DELETE', `/minimax/v2/video_generation/${encodeURIComponent(taskId)}`);
  },
  listTasks(params = {}) {
    const q = new URLSearchParams(params).toString();
    return call('GET', `/minimax/v2/query/video_generation${q ? `?${q}` : ''}`);
  },
  listSkills({ page_num = 1, page_size = 100, keyword } = {}) {
    const q = new URLSearchParams({ page_num, page_size, ...(keyword ? { keyword } : {}) }).toString();
    return call('GET', `/minimax/v2/skills?${q}`);
  },
};

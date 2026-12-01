import { ls } from './ui.js';

export const WORK_PREFIX = 'zhenzuo:work:';
const RETENTION = 10 * 24 * 60 * 60 * 1000;

export function forgetWork(id) {
  try { localStorage.removeItem(WORK_PREFIX + id); } catch {}
}

export function rememberWork(job) {
  const key = WORK_PREFIX + job.id;
  const previous = ls.get(key);
  if (previous?.updatedAt > job.updatedAt) return;
  const savedAt = job.final?.at || job.createdAt;
  if (!Number.isFinite(savedAt) || savedAt + RETENTION <= Date.now()) {
    forgetWork(job.id);
    return;
  }
  const finalThumb = job.kind === 'talk' ? job.final?.thumb : undefined;
  ls.set(key, {
    id: job.id,
    kind: job.kind,
    imported: !!job.imported,
    title: job.title,
    status: job.status,
    thumb: job.kind === 'talk' ? finalThumb || job.video?.thumb : job.thumb,
    finalThumb,
    updatedAt: job.updatedAt,
    savedAt,
    expiresAt: savedAt + RETENTION,
  });
}

export function hasWork(id) {
  return ls.get(WORK_PREFIX + id)?.expiresAt > Date.now();
}

export function listWorks() {
  const items = [];
  let keys;
  try { keys = Object.keys(localStorage); } catch { return items; }
  const now = Date.now();
  for (const key of keys) {
    if (!key.startsWith(WORK_PREFIX)) continue;
    const item = ls.get(key);
    if (item?.expiresAt > now) items.push(item);
    else forgetWork(key.slice(WORK_PREFIX.length));
  }
  return items.sort((a, b) => b.savedAt - a.savedAt);
}

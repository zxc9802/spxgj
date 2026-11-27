/* 素材库：口播（人物 / 声音 / 场景）和文字动画（音乐）共用 */
import { api } from './ui.js';

let items = null;
let loading = null;
const subs = new Set();
const emit = () => subs.forEach((fn) => fn());

/** 素材库变化时回调（加载、保存、删除） */
export function onLibrary(fn) {
  subs.add(fn);
}

export async function loadLibrary(force) {
  if (items && !force) return items;
  loading ||= api('/api/library')
    .then(({ items: list }) => {
      items = list || [];
      emit();
      return items;
    })
    .finally(() => (loading = null));
  return loading;
}

export const libItems = (kind) => (items || []).filter((x) => x.kind === kind);
export const libItem = (id) => (items || []).find((x) => x.id === id) || null;

/** 存入素材库，返回 { item, existed } */
export async function saveToLibrary(kind, file) {
  const fd = new FormData();
  fd.append('kind', kind);
  fd.append('name', file.name);
  fd.append('file', file, file.name);
  const r = await api('/api/library', { method: 'POST', body: fd });
  items ||= [];
  if (!items.some((x) => x.id === r.item.id)) items.unshift(r.item);
  emit();
  return r;
}

export async function deleteFromLibrary(id) {
  await api(`/api/library/${id}`, { method: 'DELETE' });
  items = (items || []).filter((x) => x.id !== id);
  emit();
}

/** 取回素材库里的文件，当作刚上传的文件用 */
export async function libFile(item) {
  let res;
  try {
    res = await fetch(item.url);
  } catch {
    throw new Error('无法连接本地服务，请确认 npm start 正在运行');
  }
  if (!res.ok) throw new Error(`素材「${item.name}」读取失败，可能已被删除`);
  const blob = await res.blob();
  return new File([blob], item.fileName, { type: item.mime || blob.type });
}

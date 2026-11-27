import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, dirs } from './config.js';
import { newId } from './store.js';
import { fixName } from './talk.js';

/**
 * 素材库：用户主动保存、可反复使用的素材
 * - music：文字动画的背景音乐
 * - person / voice / scene：口播视频的人物照、克隆音色、场景图
 * 文件原样保存在 data/library/，记录在 data/library.json；同一类里内容相同的文件只存一份
 */
export const LIB_KINDS = {
  music: { type: 'audio', label: '音乐' },
  voice: { type: 'audio', label: '声音' },
  person: { type: 'image', label: '人物' },
  scene: { type: 'image', label: '场景' },
};

const FILE = path.join(config.dataDir, 'library.json');
const AUDIO_EXT = /\.(m4a|aac|wav|mp3|flac|ogg|opus|webm)$/i;

let items = [];
try {
  items = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  if (!Array.isArray(items)) items = [];
} catch {
  items = [];
}

function save() {
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(items, null, 1));
  fs.renameSync(FILE + '.tmp', FILE);
}

const pub = (it) => ({
  id: it.id,
  kind: it.kind,
  name: it.name,
  fileName: it.name + it.ext,
  url: `/files/library/${it.file}`,
  mime: it.mime,
  size: it.size,
  createdAt: it.createdAt,
});

export function listLibrary(kind) {
  return items.filter((it) => !kind || it.kind === kind).sort((a, b) => b.createdAt - a.createdAt).map(pub);
}

/** 存一个上传的文件；同类里已有同样内容的文件时直接返回已有的那条 */
export function addToLibrary(kind, upload, name) {
  if (!upload) throw new Error('请选择要保存的文件');
  const drop = () => fs.rmSync(upload.path, { force: true });
  const K = LIB_KINDS[kind];
  if (!K) {
    drop();
    throw new Error('不支持的素材类型');
  }
  const orig = fixName(upload.originalname);
  const okType = K.type === 'image' ? /^image\//.test(upload.mimetype) : /^audio\//.test(upload.mimetype) || AUDIO_EXT.test(orig);
  if (!okType) {
    drop();
    throw new Error(`「${orig}」不是${K.type === 'image' ? '图片' : '音频'}文件`);
  }

  const hash = crypto.createHash('sha256').update(fs.readFileSync(upload.path)).digest('hex').slice(0, 16);
  const same = items.find((it) => it.kind === kind && it.hash === hash);
  if (same) {
    drop();
    return { item: pub(same), existed: true };
  }

  const ext = (path.extname(orig).toLowerCase().slice(0, 8) || (K.type === 'image' ? '.jpg' : '.mp3')).replace(/[^.a-z0-9]/g, '');
  const id = newId('lib_');
  const file = id + ext;
  fs.renameSync(upload.path, path.join(dirs.library, file));
  const base = String(name || orig).trim().replace(/\.[^.]{1,8}$/, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').slice(0, 40);
  const it = {
    id,
    kind,
    name: base || K.label,
    ext,
    file,
    mime: upload.mimetype || '',
    size: upload.size || 0,
    hash,
    createdAt: Date.now(),
  };
  items.push(it);
  save();
  return { item: pub(it), existed: false };
}

export function removeFromLibrary(id) {
  const i = items.findIndex((it) => it.id === id);
  if (i < 0) throw Object.assign(new Error('素材不存在'), { status: 404 });
  fs.rmSync(path.join(dirs.library, items[i].file), { force: true });
  items.splice(i, 1);
  save();
}

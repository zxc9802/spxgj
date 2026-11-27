import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, dirs } from './config.js';
import { newId } from './store.js';
import { fixName } from './talk.js';
import { cloudLibrary, listCloudAssets, putCloudAsset, removeCloudAsset, copyCloudAsset } from './library-cos.js';

/**
 * 素材库：用户主动保存、可反复使用的素材
 * - music：文字动画的背景音乐
 * - person / voice / scene：口播视频的人物照、克隆音色、场景图
 * 配置 COS 时，文件与元数据都存在 COS；未配置时沿用本地素材库。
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

async function fileHash(src) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(src)) hash.update(chunk);
  return hash.digest('hex');
}

async function migrateLocalAssets() {
  for (const item of items) {
    if (item.cosLibrary === cloudLibrary || !Object.hasOwn(LIB_KINDS, item.kind)) continue;
    const source = path.join(dirs.library, path.basename(item.file));
    if (!fs.existsSync(source)) continue;
    await putCloudAsset({ ...item, hash: await fileHash(source), size: fs.statSync(source).size }, source);
    item.cosLibrary = cloudLibrary;
    save();
  }
}

let migration;
function migrateOnce() {
  migration ||= migrateLocalAssets().catch((err) => {
    migration = null;
    throw err;
  });
  return migration;
}

async function libraryAssets(kind) {
  if (!cloudLibrary) return items.filter((it) => !kind || it.kind === kind);
  await migrateOnce();
  return listCloudAssets(kind);
}

export async function listLibrary(kind) {
  if (kind && (typeof kind !== 'string' || !Object.hasOwn(LIB_KINDS, kind))) return [];
  const matches = await libraryAssets(kind);
  return matches.sort((a, b) => b.createdAt - a.createdAt).map(pub);
}

export async function copyLibraryMusic(destination, id) {
  const tracks = await libraryAssets('music');
  if (id === undefined && !tracks.length) return '';
  const track = id === undefined ? tracks[crypto.randomInt(tracks.length)] : tracks.find((item) => item.id === id);
  if (!track) throw new Error('预览使用的配乐已从音乐库移除，请重新选择配乐');
  if (cloudLibrary) await copyCloudAsset(track.id, destination);
  else await fs.promises.copyFile(path.join(dirs.library, track.file), destination);
  return destination;
}

/** 存一个上传的文件；同类里已有同样内容的文件时直接返回已有的那条 */
export async function addToLibrary(kind, upload, name) {
  if (!upload) throw new Error('请选择要保存的文件');
  try {
    const K = typeof kind === 'string' && Object.hasOwn(LIB_KINDS, kind) && LIB_KINDS[kind];
    if (!K) throw new Error('不支持的素材类型');
    const orig = fixName(upload.originalname);
    const okType = K.type === 'image' ? /^image\//.test(upload.mimetype) : /^audio\//.test(upload.mimetype) || AUDIO_EXT.test(orig);
    if (!okType) throw new Error(`「${orig}」不是${K.type === 'image' ? '图片' : '音频'}文件`);

    const hash = await fileHash(upload.path);
    const ext = (path.extname(orig).toLowerCase().slice(0, 8) || (K.type === 'image' ? '.jpg' : '.mp3')).replace(/[^.a-z0-9]/g, '');
    const base = String(name || orig).trim().replace(/\.[^.]{1,8}$/, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').slice(0, 40);
    const meta = { kind, name: base || K.label, ext, mime: upload.mimetype || '', size: upload.size || 0, hash, createdAt: Date.now() };

    if (cloudLibrary) {
      await migrateOnce();
      const { item, existed } = await putCloudAsset(meta, upload.path);
      return { item: pub(item), existed };
    }

    const same = items.find((it) => it.kind === kind && (it.hash === hash || it.hash === hash.slice(0, 16)));
    if (same) return { item: pub(same), existed: true };
    const id = newId('lib_');
    const file = id + ext;
    fs.renameSync(upload.path, path.join(dirs.library, file));
    const item = { ...meta, id, file };
    items.push(item);
    save();
    return { item: pub(item), existed: false };
  } finally {
    fs.rmSync(upload.path, { force: true });
  }
}

export async function removeFromLibrary(id) {
  if (cloudLibrary) {
    await migrateOnce();
    return removeCloudAsset(id);
  }
  const i = items.findIndex((it) => it.id === id);
  if (i < 0) throw Object.assign(new Error('素材不存在'), { status: 404 });
  fs.rmSync(path.join(dirs.library, items[i].file), { force: true });
  items.splice(i, 1);
  save();
}

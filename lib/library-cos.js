import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import COS from 'cos-nodejs-sdk-v5';
import { config } from './config.js';

const { bucket: Bucket, region: Region, secretId: SecretId, secretKey: SecretKey } = config.cos;
const settings = [Bucket, Region, SecretId, SecretKey];
if (settings.some(Boolean) && !settings.every(Boolean)) {
  throw new Error('请在服务端完整配置 COS_BUCKET、COS_REGION、COS_SECRET_ID 和 COS_SECRET_KEY');
}

export const cloudLibrary = settings.every(Boolean) ? `${Bucket}/${Region}` : '';
const cos = cloudLibrary ? new COS({ SecretId, SecretKey, Protocol: 'https:', Timeout: 30000 }) : null;
const prefix = 'spxgj/library/';
const objectId = /^(person|scene|voice|music)\/([a-f0-9]{64})$/;

function cosError(err) {
  const code = /^[A-Za-z0-9_-]+$/.test(err.code || '') ? err.code : err.statusCode || '';
  return Object.assign(new Error(`素材库暂时无法访问腾讯云 COS${code ? `（${code}）` : ''}`), { status: 502 });
}

function keyOf(id) {
  const match = /^lib_cos_(person|scene|voice|music)_([a-f0-9]{64})$/.exec(id);
  return match ? `${prefix}${match[1]}/${match[2]}` : null;
}

function notFound() {
  return Object.assign(new Error('素材不存在'), { status: 404 });
}

async function itemAt(key) {
  const [, kind, hash] = objectId.exec(key.slice(prefix.length));
  let head;
  try {
    head = await cos.headObject({ Bucket, Region, Key: key });
  } catch (err) {
    if (err.statusCode === 404) return null;
    throw cosError(err);
  }
  const h = head.headers;
  const metadata = h['x-cos-meta-library'];
  if (!metadata) return null;
  const { name, ext, createdAt } = JSON.parse(Buffer.from(metadata, 'base64url').toString('utf8'));
  const id = `lib_cos_${kind}_${hash}`;
  return { id, file: id, kind, name, ext, mime: h['content-type'] || '', size: Number(h['content-length']), createdAt };
}

export async function listCloudAssets(kind) {
  const items = [];
  let marker;
  do {
    const page = await cos.getBucket({ Bucket, Region, Prefix: kind ? `${prefix}${kind}/` : prefix, Marker: marker }).catch((err) => { throw cosError(err); });
    const keys = (page.Contents || []).map(({ Key }) => Key).filter((key) => objectId.test(key.slice(prefix.length)));
    for (let i = 0; i < keys.length; i += 12) {
      const batch = await Promise.all(keys.slice(i, i + 12).map(itemAt));
      items.push(...batch.filter(Boolean));
    }
    marker = page.IsTruncated === 'true' ? page.NextMarker || page.Contents?.at(-1)?.Key : undefined;
  } while (marker);
  return items;
}

export async function putCloudAsset({ kind, hash, name, ext, mime, size, createdAt }, source) {
  const key = `${prefix}${kind}/${hash}`;
  const previous = await itemAt(key);
  if (previous) return { item: previous, existed: true };
  const metadata = Buffer.from(JSON.stringify({ name, ext, createdAt })).toString('base64url');
  try {
    await cos.putObject({
      Bucket, Region, Key: key,
      ACL: 'private',
      Body: fs.createReadStream(source),
      ContentLength: size,
      ContentType: mime || 'application/octet-stream',
      Headers: { 'x-cos-meta-library': metadata, 'x-cos-forbid-overwrite': 'true' },
    });
  } catch (err) {
    if (err.statusCode !== 409) throw cosError(err);
    const concurrent = await itemAt(key);
    if (!concurrent) throw cosError(err);
    return { item: concurrent, existed: true };
  }
  const id = `lib_cos_${kind}_${hash}`;
  return { item: { id, file: id, kind, name, ext, mime, size, createdAt }, existed: false };
}

export async function removeCloudAsset(id) {
  const key = keyOf(id);
  if (!key || !(await itemAt(key))) throw notFound();
  await cos.deleteObject({ Bucket, Region, Key: key }).catch((err) => { throw cosError(err); });
}

export async function copyCloudAsset(id, destination) {
  const key = keyOf(id);
  if (!key) throw notFound();
  try {
    await pipeline(cos.getObjectStream({ Bucket, Region, Key: key }), fs.createWriteStream(destination));
  } catch (err) {
    if (err.statusCode === 404) throw notFound();
    throw cosError(err);
  }
}

export async function sendCloudAsset(req, res) {
  const key = keyOf(req.params.file);
  if (!key) throw notFound();
  const method = req.method === 'HEAD' ? 'HEAD' : 'GET';
  const url = cos.getObjectUrl({ Bucket, Region, Key: key, Method: method, Sign: true, Expires: 60 });
  const abort = new AbortController();
  res.once('close', () => abort.abort());
  const headers = req.headers.range ? { Range: req.headers.range } : {};
  let upstream;
  try {
    upstream = await fetch(url, { method, headers, redirect: 'error', signal: abort.signal });
  } catch (err) {
    if (abort.signal.aborted) return;
    throw cosError(err);
  }
  if (!upstream.ok && upstream.status !== 416) {
    await upstream.body?.cancel();
    if (upstream.status === 404) throw notFound();
    throw cosError({ statusCode: upstream.status });
  }

  res.status(upstream.status).set({
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Content-Type-Options': 'nosniff',
  });
  for (const name of ['accept-ranges', 'content-type', 'content-length', 'content-range']) {
    const value = upstream.headers.get(name);
    if (value) res.set(name, value);
  }
  if (upstream.body) await pipeline(Readable.fromWeb(upstream.body), res);
  else res.end();
}

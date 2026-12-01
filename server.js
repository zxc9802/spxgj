import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import multer from 'multer';
import { config, dirs } from './lib/config.js';
import { store } from './lib/store.js';
import { h3 } from './lib/h3.js';
import { LANGS, MOTION_THEMES, MOTION_RATIOS, MOTION_PACE } from './lib/prompts.js';
import * as talk from './lib/talk.js';
import * as motion from './lib/motion.js';
import { closeBrowser } from './lib/renderer.js';
import { publicStyles } from './lib/presets.js';
import { publicVoices } from './lib/voices.js';
import { listLibrary, addToLibrary, removeFromLibrary } from './lib/library.js';
import { cloudLibrary, sendCloudAsset } from './lib/library-cos.js';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '8mb' }));

const tmpDir = path.join(dirs.uploads, '_tmp');
fs.mkdirSync(tmpDir, { recursive: true });
const upload = multer({ dest: tmpDir, limits: { fileSize: 500 * 1024 * 1024, files: 20 } });

/* ---------------- 静态资源 ---------------- */
app.use(
  '/fonts',
  (req, res, next) => {
    res.set('Access-Control-Allow-Origin', '*');
    next();
  },
  express.static(path.join(config.publicDir, 'fonts'), { maxAge: '365d', immutable: true })
);
app.use('/files/outputs', express.static(dirs.outputs, { maxAge: 0 }));

const wrap = (fn) => (req, res) =>
  Promise.resolve(fn(req, res)).catch((e) => {
    console.warn(`[${req.method} ${req.path}] ${e.message || e}`);
    if (!res.headersSent) res.status(e.status && e.status < 600 ? e.status : 400).json({ error: e.message || String(e) });
  });

if (cloudLibrary) app.get('/files/library/:file', wrap(sendCloudAsset));
else app.use('/files/library', express.static(dirs.library, { maxAge: 0 }));
app.use(express.static(config.publicDir, { maxAge: 0 }));

const publicJob = (j) => (j?.kind === 'motion' ? motion.publicMotion(j) : j);

/* ---------------- 基础信息 ---------------- */
app.get('/api/config', (req, res) => {
  res.json({
    keys: { h3: !!config.h3.apiKey, fal: !!config.fal.key },
    defaultDubbingVoice: !!config.dubbing.speakerUrl,
    models: { h3: config.h3.model, vision: config.fal.visionModel, code: config.fal.codeModel },
    h3Base: config.h3.baseUrl,
    langs: Object.fromEntries(Object.entries(LANGS).map(([k, v]) => [k, { name: v.name, unit: v.unit, rate: v.rate }])),
    motion: { themes: MOTION_THEMES, ratios: MOTION_RATIOS, pace: MOTION_PACE },
    talkStyles: publicStyles(),
    importMaxSeconds: talk.IMPORT_MAX_SECONDS,
  });
});

app.get(
  '/api/skills',
  wrap(async (req, res) => {
    const d = await h3.listSkills({ keyword: req.query.keyword });
    res.json({ items: d?.items || [], total: d?.total || 0 });
  })
);

/* ---------------- 任务列表 ---------------- */
app.get('/api/jobs/:id', wrap(async (req, res) => {
  const { id } = req.params;
  let j = store.get(id);
  if (j?.kind === 'talk' && j.status === 'done' && j.final?.url && !j.final.thumb) {
    await talk.ensureFinalThumb(id);
    j = store.get(id);
  }
  if (!j) return res.status(404).json({ error: '任务不存在' });
  res.json({ job: publicJob(j) });
}));

app.delete(
  '/api/jobs/:id',
  wrap(async (req, res) => {
    const j = store.get(req.params.id);
    if (!j) return res.status(404).json({ error: '任务不存在' });
    if (['composing', 'cutting', 'rendering', 'preparing', 'submitting', 'downloading', 'dubbing', 'lipsync'].includes(j.status)) throw new Error('任务处理中，暂时不能删除');
    if (j.kind === 'talk') talk.removeTalkFiles(j.id);
    else motion.removeMotionFiles(j.id);
    store.remove(j.id);
    res.json({ ok: true });
  })
);

/* ---------------- 素材库（音乐 / 人物 / 声音 / 场景） ---------------- */
app.get('/api/library', wrap(async (req, res) => {
  res.json({ items: await listLibrary(req.query.kind) });
}));

app.post(
  '/api/library',
  upload.single('file'),
  wrap(async (req, res) => {
    res.json(await addToLibrary(req.body?.kind, req.file, req.body?.name));
  })
);

app.delete(
  '/api/library/:id',
  wrap(async (req, res) => {
    await removeFromLibrary(req.params.id);
    res.json({ ok: true });
  })
);

/* ---------------- 口播视频 ---------------- */
app.post(
  '/api/talk',
  upload.fields([
    { name: 'images', maxCount: 9 },
    { name: 'audios', maxCount: 3 },
  ]),
  wrap(async (req, res) => {
    const files = { images: req.files?.images || [], audios: req.files?.audios || [] };
    try {
      const job = talk.createTalkJob(req.body, files);
      res.json({ job });
    } catch (e) {
      for (const f of [...files.images, ...files.audios]) fs.rmSync(f.path, { force: true });
      throw e;
    }
  })
);

app.post(
  '/api/talk/import',
  upload.single('video'),
  wrap(async (req, res) => {
    res.json({ job: await talk.createImportJob(req.body, req.file) });
  })
);

app.post('/api/talk/prompt', (req, res) => {
  res.json({ prompt: talk.previewPrompt(req.body || {}) });
});

/** 各个声音的实测语速，前端估时长用 */
app.get('/api/voices', (req, res) => {
  res.json({ voices: publicVoices() });
});

/** 剪掉 / 恢复校对出来的多余台词：ids 是要剪掉的段落 */
app.post(
  '/api/jobs/:id/cuts',
  wrap(async (req, res) => {
    const j = store.get(req.params.id);
    if (!j || j.kind !== 'talk') return res.status(404).json({ error: '任务不存在' });
    if (!j.video) throw new Error('视频还没有准备好');
    if (['analyzing', 'composing', 'cutting'].includes(j.status)) throw new Error('正在处理中，请稍候');
    res.json({ job: talk.userSetCuts(j.id, req.body?.ids) });
  })
);

app.post(
  '/api/jobs/:id/cancel',
  wrap(async (req, res) => {
    res.json({ job: await talk.cancelTalk(req.params.id) });
  })
);

app.put(
  '/api/jobs/:id/overlay',
  wrap(async (req, res) => {
    const j = store.get(req.params.id);
    if (!j || j.kind !== 'talk') return res.status(404).json({ error: '任务不存在' });
    // 剪辑会换算字幕时间，期间的保存会被覆盖，直接拒绝
    if (j.status === 'cutting') throw new Error('正在剪辑视频，请稍候');
    const overlay = talk.sanitizeOverlay(req.body, j.overlay);
    res.json({ job: store.update(j.id, { overlay }) });
  })
);

app.post(
  '/api/jobs/:id/analyze',
  wrap(async (req, res) => {
    const j = store.get(req.params.id);
    if (!j || j.kind !== 'talk') return res.status(404).json({ error: '任务不存在' });
    if (!j.video) throw new Error('视频还没有准备好');
    if (['analyzing', 'composing', 'cutting'].includes(j.status)) throw new Error('正在处理中，请稍候');
    talk.analyze(j.id).catch(() => {});
    res.json({ job: store.get(j.id) });
  })
);

app.post(
  '/api/jobs/:id/compose',
  wrap(async (req, res) => {
    const j = store.get(req.params.id);
    if (!j || j.kind !== 'talk') return res.status(404).json({ error: '任务不存在' });
    if (!j.video) throw new Error('视频还没有准备好');
    if (['analyzing', 'composing', 'cutting'].includes(j.status)) throw new Error('正在处理中，请稍候');
    if (req.body && Object.keys(req.body).length) store.update(j.id, { overlay: talk.sanitizeOverlay(req.body, j.overlay) });
    talk.compose(j.id).catch(() => {});
    res.json({ job: store.get(j.id) });
  })
);

/* ---------------- 文字动画 ---------------- */
function sse(res) {
  res.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  let open = true;
  res.on('close', () => (open = false));
  const ping = setInterval(() => open && res.write(': ping\n\n'), 15000);
  return {
    send(event, data) {
      if (open) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    },
    end() {
      clearInterval(ping);
      if (open) res.end();
    },
  };
}

app.post('/api/motion/generate', async (req, res) => {
  const s = sse(res);
  try {
    await motion.generateMotion(req.body || {}, s.send);
  } catch (e) {
    s.send('error', { message: e.message });
  }
  s.end();
});

app.post('/api/motion/:id/revise', async (req, res) => {
  const s = sse(res);
  try {
    await motion.reviseMotion(req.params.id, req.body?.instruction, s.send);
  } catch (e) {
    s.send('error', { message: e.message });
  }
  s.end();
});

app.put(
  '/api/motion/:id/code',
  wrap(async (req, res) => {
    res.json({ job: motion.saveMotionCode(req.params.id, req.body?.html) });
  })
);

app.post(
  '/api/motion/:id/render',
  upload.single('bgm'),
  wrap(async (req, res) => {
    res.json({ job: motion.renderMotion(req.params.id, req.file, req.body?.bgmId) });
  })
);

app.get('/motion-page/:id', (req, res) => {
  const j = store.get(req.params.id);
  if (!j || j.kind !== 'motion' || !j.html) return res.status(404).send('not found');
  const { html, nonce } = motion.motionPageHTML(j);
  res.set({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': [
      "default-src 'self' data: blob:",
      `script-src 'nonce-${nonce}'`,
      "style-src 'self' 'unsafe-inline'",
      "font-src 'self' data:",
      "img-src 'self' data: blob:",
      "connect-src 'none'",
      "form-action 'none'",
      "base-uri 'none'",
      "frame-ancestors 'self'",
    ].join('; '),
  });
  res.send(html);
});

/* ---------------- 启动 ---------------- */
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) return res.status(400).json({ error: `上传失败：${err.message}` });
  next(err);
});

talk.recoverTalkJobs();
motion.recoverMotionJobs();
talk.startPoller();

const server = app.listen(config.port, '0.0.0.0', () => {
  console.log(`\n  ✦ 帧作 · AI 短视频工坊已启动`);
  console.log(`  → http://localhost:${config.port}\n`);
  if (!config.h3.apiKey) console.warn('  ⚠ 未配置 H3_API_KEY（.env）');
  if (!config.fal.key) console.warn('  ⚠ 未配置 FAL_KEY（.env）');
});

async function shutdown() {
  store.flush();
  await closeBrowser();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

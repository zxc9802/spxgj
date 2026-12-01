import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EnvHttpProxyAgent, setGlobalDispatcher } from 'undici';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

export const config = {
  port: Number(process.env.PORT || 5180),
  h3: {
    baseUrl: (process.env.H3_BASE_URL || 'https://cp.compshare.cn').replace(/\/+$/, ''),
    apiKey: process.env.H3_API_KEY || '',
    model: process.env.H3_MODEL || 'MiniMax-H3',
  },
  fal: {
    key: process.env.FAL_KEY || '',
    visionModel: process.env.GEMINI_MODEL || 'google/gemini-3.8-flash',
    codeModel: process.env.DEEPSEEK_MODEL || 'deepseek/deepseek-v4.1-flash',
  },
  dubbing: {
    speakerUrl: process.env.INDEXTTS_SPEAKER_AUDIO_URL || '',
    englishReferenceUrl: process.env.ZONOS2_REFERENCE_AUDIO_URL || '',
    englishReferencePath: process.env.ZONOS2_REFERENCE_AUDIO_PATH || '',
    qwenKey: process.env.QWEN_TTS_API_KEY || process.env.DASHSCOPE_API_KEY || '',
    qwenBaseUrl: (process.env.QWEN_TTS_BASE_URL || 'https://dashscope.aliyuncs.com').replace(/\/+$/, ''),
    malayVoiceId: process.env.QWEN_MALAY_VOICE_ID || '',
  },
  cos: {
    bucket: process.env.COS_BUCKET || '',
    region: process.env.COS_REGION || '',
    secretId: process.env.COS_SECRET_ID || '',
    secretKey: process.env.COS_SECRET_KEY || '',
  },
  chromePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  proxy: process.env.OUTBOUND_PROXY || '',
  // 可用 DATA_DIR 指向别的目录（例如测试时不动正式数据）
  dataDir: process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data'),
  publicDir: path.join(ROOT, 'public'),
};

export const dirs = {
  uploads: path.join(config.dataDir, 'uploads'),
  outputs: path.join(config.dataDir, 'outputs'),
  library: path.join(config.dataDir, 'library'),
};
for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });

// 如需通过代理访问 H3 / fal，在 .env 里设置 OUTBOUND_PROXY=http://127.0.0.1:7890
if (config.proxy) {
  setGlobalDispatcher(
    new EnvHttpProxyAgent({ httpProxy: config.proxy, httpsProxy: config.proxy, noProxy: 'localhost,127.0.0.1,::1' })
  );
}

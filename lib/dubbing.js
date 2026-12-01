import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { config } from './config.js';
import { extractJSON, queuedDubModel, uploadToFal } from './fal.js';
import { fileToDataUrl as dataUrl, ffmpeg, probe } from './media.js';
import { normalizeSpeechSpeed } from '../public/shared/speech.js';

const INDEX_TTS = 'fal-ai/index-tts-2/text-to-speech';
const ZONOS = 'fal-ai/zonos2';
const CHATTERBOX = 'fal-ai/chatterbox/speech-to-speech';
const AUDIO_ANALYSIS = 'openrouter/router/audio';
const QWEN = 'qwen-audio-3.0-tts-plus';
const LIP_SYNC = 'veed/lipsync';
const EMOTIONS = ['平静', '温和', '轻快', '兴奋', '严肃', '悲伤', '紧张', '愤怒'];
const INTENSITIES = ['克制', '自然', '强烈'];

export function validateDubbing(script, language, modes) {
  if (!config.fal.key) throw new Error('口播配音与对口型需要配置 FAL_KEY');
  if (modes.includes('dialogue')) return;
  if (!script) throw new Error('请填写口播文案，或上传音频并选择「直接用对白」');
  const settings = config.dubbing;
  if (!modes.includes('voice') && !settings.speakerUrl) throw new Error('请上传一段参考音色，或配置默认音色');
  if (language === 'en' && !modes.includes('voice') && !settings.englishReferenceUrl && !fs.existsSync(settings.englishReferencePath)) {
    throw new Error('英语配音需要配置 ZONOS2_REFERENCE_AUDIO_URL 或 ZONOS2_REFERENCE_AUDIO_PATH');
  }
  if (language === 'ms' && (!settings.qwenKey || !settings.malayVoiceId)) {
    throw new Error('马来语配音需要配置 QWEN_TTS_API_KEY 和 QWEN_MALAY_VOICE_ID');
  }
}

function falMedia(value) {
  const url = new URL(typeof value === 'string' ? value : value?.url);
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !/(^|\.)fal\.media$|^storage\.googleapis\.com$/i.test(url.hostname)) {
    throw new Error('fal 返回的媒体地址无效');
  }
  return url.href;
}

async function download(url, file) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(180_000) });
  if (!response.ok || !response.body) throw new Error(`媒体下载失败（HTTP ${response.status}）`);
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(`${file}.part`));
  fs.renameSync(`${file}.part`, file);
}

async function malayPronunciation(script, dir, getInstruction) {
  const file = path.join(dir, 'malay.wav');
  if (fs.existsSync(file)) return dataUrl(file, 'audio/wav');
  const receipt = path.join(dir, 'malay.json');
  let audioUrl = fs.existsSync(receipt) && JSON.parse(fs.readFileSync(receipt, 'utf8')).audioUrl;
  if (!audioUrl) {
    if (fs.existsSync(receipt)) throw new Error('上一次马来语配音提交结果不明，请先核对百炼任务');
    const settings = config.dubbing;
    const instruction = await getInstruction?.();
    fs.writeFileSync(receipt, '{}', { flag: 'wx' });
    const response = await fetch(`${settings.qwenBaseUrl}/api/v1/services/audio/tts/SpeechSynthesizer`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(120_000),
      headers: { Authorization: `Bearer ${settings.qwenKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: QWEN, input: { text: script, voice: settings.malayVoiceId,
        format: 'wav', sample_rate: 24000, rate: 1, language_hints: ['ms'], ...(instruction && { instruction }) } }),
    });
    if (!response.ok) throw new Error(`百炼配音失败（HTTP ${response.status}）`);
    const result = await response.json();
    if (result.code || result.output?.finish_reason !== 'stop' || !result.output?.audio?.url) {
      throw new Error('百炼未返回完成的马来语配音');
    }
    audioUrl = result.output.audio.url;
    fs.writeFileSync(`${receipt}.tmp`, JSON.stringify({ audioUrl }));
    fs.renameSync(`${receipt}.tmp`, receipt);
  }
  const url = new URL(audioUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port ||
      !/^dashscope-result-[a-z0-9-]+\.oss-[a-z0-9-]+\.aliyuncs\.com$/.test(url.hostname)) {
    throw new Error('百炼返回的音频地址无效');
  }
  url.protocol = 'https:';
  await download(url.href, file);
  return dataUrl(file, 'audio/wav');
}

async function referenceInstruction(run, audioUrl) {
  const result = await run(AUDIO_ANALYSIS, 'emotion', async () => ({
    audio_url: audioUrl,
    model: config.fal.visionModel,
    prompt: `根据参考录音中人声的语调、重音和情绪强度做判断。只输出 JSON，emotion 从「${EMOTIONS.join('、')}」中选一项，intensity 从「${INTENSITIES.join('、')}」中选一项。不要转写录音内容。`,
    temperature: 0.1,
  }));
  const { emotion, intensity } = extractJSON(result.output);
  if (!EMOTIONS.includes(emotion) || !INTENSITIES.includes(intensity)) throw new Error('没有识别出有效的参考情绪');
  return `用马来语朗读给定正文，表现${emotion}的情绪，演绎强度${intensity}。`;
}

async function synthesize(input, dir) {
  const run = (model, step, makeInput) => queuedDubModel(model, path.join(dir, `${step}.request`), makeInput);
  const voice = input.audios.find((a) => a.mode === 'voice');
  const speaker = () => voice ? uploadToFal(voice.file, voice.mime) : Promise.resolve(config.dubbing.speakerUrl);
  const { script, language } = input;
  const matchRecording = input.matchReferenceEmotion && !!voice;
  if (language !== 'ms' && (language !== 'en' || matchRecording)) {
    const voiceResult = await run(INDEX_TTS, 'speech', async () => {
      const audioUrl = await speaker();
      return {
        prompt: script, audio_url: audioUrl, strength: 0.8, should_use_prompt_for_emotion: false,
        ...(matchRecording ? { emotional_audio_url: audioUrl } : { emotional_strengths: { calm: 1 } }),
      };
    });
    return falMedia(voiceResult.audio);
  }
  const converted = await run(CHATTERBOX, 'speech', async () => {
    const audioUrl = await speaker();
    const getInstruction = matchRecording ? () => referenceInstruction(run, audioUrl) : undefined;
    const pronunciation = language === 'ms' ? await malayPronunciation(script, dir, getInstruction) : falMedia((await run(ZONOS, 'english', async () => ({
      text: script, language: 'en_gb', accurate_mode: false, seed: 20261022,
      reference_audio_url: config.dubbing.englishReferenceUrl || dataUrl(config.dubbing.englishReferencePath, 'audio/wav'),
    }))).audio);
    return { source_audio_url: pronunciation, target_voice_audio_url: audioUrl };
  });
  return falMedia(converted.audio);
}

async function joinAudio(tracks, output, speed = 1) {
  const inputs = tracks.flatMap((a) => ['-i', a.src]);
  const mono = 'aformat=sample_rates=24000:channel_layouts=mono';
  const normalize = tracks.map((_, i) => `[${i}:a:0]${mono}[a${i}]`).join(';');
  const channels = tracks.map((_, i) => `[a${i}]`).join('');
  const tempo = speed === 1 ? '' : `,atempo=${speed}`;
  await ffmpeg([...inputs, '-filter_complex', `${normalize};${channels}concat=n=${tracks.length}:v=0:a=1${tempo}[joined]`, '-map', '[joined]', output]);
}

async function makeSpeech(input, dir, output) {
  const dialogue = input.audios.filter((a) => a.mode === 'dialogue');
  const pending = path.join(dir, 'speech.pending.wav');
  const speed = normalizeSpeechSpeed(input.speechSpeed);
  if (dialogue.length) {
    await joinAudio(dialogue, pending, speed);
  } else {
    const generated = path.join(dir, 'speech-provider.audio');
    if (!fs.existsSync(generated)) await download(await synthesize(input, dir), generated);
    const tempo = input.language === 'ms' ? speed * 1.2 : speed;
    const filter = tempo === 1 ? [] : ['-af', `atempo=${tempo.toFixed(2)}`];
    await ffmpeg(['-i', generated, '-map', '0:a:0', ...filter, '-ac', '1', '-ar', '24000', pending]);
  }
  fs.renameSync(pending, output);
}

export async function prepareSpeech(input, dir) {
  const file = path.join(dir, 'speech.wav');
  if (!fs.existsSync(file)) await makeSpeech(input, dir, file);
  const voice = await probe(file);
  if (!voice.hasAudio || voice.audioDuration < 1.2) throw new Error('标准对口型至少需要 1.2 秒配音');
  if (voice.audioDuration > 90) throw new Error('配音超过单段对口型时长，请将文案或对白拆成较短片段');
  return { file, duration: voice.audioDuration };
}

export async function dubVideo({ input, video, dir, onStage }) {
  const prepared = path.join(dir, 'sync-input.mp4');
  const aligned = input.h3Audio ? prepared : path.join(dir, 'sync-provider.mp4');
  const output = path.join(dir, 'dubbed.mp4');
  if (fs.existsSync(output)) return output;
  if (!fs.existsSync(path.join(dir, 'speech.wav'))) {
    const hasDialogue = input.audios.some((a) => a.mode === 'dialogue');
    onStage('dubbing', hasDialogue ? '正在准备上传的对白…' : '正在按原文生成配音…');
  }
  const voice = await prepareSpeech(input, dir);

  onStage('lipsync', input.h3Audio ? '正在将上传对白封装到 H3 画面…' : '正在让画面匹配配音与口型…');
  if (!fs.existsSync(aligned)) {
    const picture = await probe(video);
    if (!picture.hasVideo) throw new Error('H3 没有返回有效画面');
    const pad = Math.max(0, voice.duration - picture.videoDuration);
    if (input.speechFirst && pad > Math.max(0.12, 2 / picture.fps)) {
      throw new Error(`H3 实际返回 ${picture.videoDuration.toFixed(1)} 秒画面，短于 ${voice.duration.toFixed(1)} 秒配音`);
    }
    const padding = pad ? ['-vf', `tpad=stop_mode=clone:stop_duration=${pad.toFixed(3)}`] : [];
    const pending = path.join(dir, 'sync-input.pending.mp4');
    await ffmpeg(['-i', video, '-map', '0:v:0', '-an', ...padding,
      '-t', voice.duration.toFixed(3), '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', pending]);
    fs.renameSync(pending, prepared);
    if (!input.h3Audio) {
      const result = await queuedDubModel(LIP_SYNC, path.join(dir, 'lipsync.request'), async () => ({
        video_url: await uploadToFal(prepared, 'video/mp4'), audio_url: await uploadToFal(voice.file, 'audio/wav'),
      }));
      await download(falMedia(result.video || result.video_url), aligned);
    }
  }

  const picture = await probe(aligned);
  if (!picture.hasVideo || Math.abs(picture.videoDuration - voice.duration) > Math.max(0.12, 2 / picture.fps)) {
    throw new Error('对口型画面与配音时长不一致，请检查生成结果');
  }
  const pending = path.join(dir, 'dubbed.pending.mp4');
  const music = input.audios.filter((a) => a.mode === 'bgm');
  const musicFile = music.length > 1 ? path.join(dir, 'bgm.wav') : music[0]?.src;
  if (music.length > 1) await joinAudio(music, musicFile);
  const sound = musicFile ? ['-stream_loop', '-1', '-i', musicFile, '-filter_complex',
    '[1:a:0][2:a:0]amix=inputs=2:duration=first:weights=0.88 0.12:normalize=0[sound]', '-map', '[sound]'] : ['-map', '1:a:0'];
  await ffmpeg(['-i', aligned, '-i', voice.file, ...sound, '-map', '0:v:0', '-t', voice.duration.toFixed(3),
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', pending]);
  fs.renameSync(pending, output);
  return output;
}

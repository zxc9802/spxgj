import { spawn } from 'node:child_process';
import fs from 'node:fs';

/** 运行命令，返回 stdout/stderr */
export function run(cmd, args, { input } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => {
      if (code === 0) resolve({ stdout: out, stderr: err });
      else reject(new Error(`${cmd} 退出码 ${code}: ${err.slice(-800)}`));
    });
    if (input) p.stdin.end(input);
    else p.stdin.end();
  });
}

export const ffmpeg = (args) => run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);

/** 读取媒体信息 */
export async function probe(file) {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  const d = JSON.parse(stdout);
  const v = d.streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  const a = d.streams.find((s) => s.codec_type === 'audio');
  let width = v?.width || 0;
  let height = v?.height || 0;
  const rot = Number(
    v?.tags?.rotate ?? v?.side_data_list?.find((x) => x.rotation !== undefined)?.rotation ?? 0
  );
  if (Math.abs(rot) === 90 || Math.abs(rot) === 270) [width, height] = [height, width];
  let fps = 0;
  if (v?.avg_frame_rate && v.avg_frame_rate !== '0/0') {
    const [n, m] = v.avg_frame_rate.split('/').map(Number);
    fps = m ? n / m : n;
  }
  return {
    duration: parseFloat(d.format?.duration) || parseFloat(v?.duration) || parseFloat(a?.duration) || 0,
    videoDuration: parseFloat(v?.duration) || parseFloat(d.format?.duration) || 0,
    audioDuration: parseFloat(a?.duration) || parseFloat(d.format?.duration) || 0,
    width,
    height,
    fps: fps || 24,
    hasVideo: !!v,
    hasAudio: !!a,
    vcodec: v?.codec_name || '',
    pixFmt: v?.pix_fmt || '',
    acodec: a?.codec_name || '',
    size: Number(d.format?.size) || 0,
    format: d.format?.format_name || '',
  };
}

/** 图片预处理：转 JPEG、限制宽高 256~2048、宽高比 0.4~2.5（超出则补边） */
export async function prepImage(src, dst) {
  const p = await probe(src);
  if (!p.width || !p.height) throw new Error('无法识别图片尺寸');
  const filters = [];
  const ar = p.width / p.height;
  if (ar > 2.5) filters.push('pad=iw:ceil(iw/2.5/2)*2:(ow-iw)/2:(oh-ih)/2:color=black');
  else if (ar < 0.4) filters.push('pad=ceil(ih*0.4/2)*2:ih:(ow-iw)/2:(oh-ih)/2:color=black');
  filters.push("scale='min(2048,iw)':'min(2048,ih)':force_original_aspect_ratio=decrease");
  filters.push("scale='max(256,iw)':'max(256,ih)':force_original_aspect_ratio=increase");
  filters.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');
  await ffmpeg(['-i', src, '-frames:v', '1', '-vf', filters.join(','), '-q:v', '2', dst]);
  return probe(dst);
}

/** 参考音频预处理：截取并转 MP3 */
export async function prepAudio(src, dst, { duration }) {
  await ffmpeg(['-i', src, '-t', duration.toFixed(2), '-vn', '-ac', '2', '-ar', '44100', '-c:a', 'libmp3lame', '-b:a', '192k', dst]);
  return probe(dst);
}

/** 生成给 AI 读的低码率代理视频 */
export async function makeAnalysisProxy(src, dst) {
  await ffmpeg([
    '-i', src,
    '-vf', "scale='if(lt(iw,ih),360,-2)':'if(lt(iw,ih),-2,360)',fps=12",
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '32',
    '-c:a', 'aac', '-b:a', '64k', '-ac', '1',
    '-movflags', '+faststart', dst,
  ]);
  return dst;
}

/** 语音转录用单声道，保留音轨相对视频开头的时间。 */
export async function extractAnalysisAudio(src, dst) {
  await ffmpeg(['-i', src, '-map', '0:a:0', '-af', 'aresample=16000:first_pts=0', '-ac', '1', '-c:a', 'pcm_s16le', dst]);
}

export async function thumbnail(src, dst, t = 0) {
  await ffmpeg(['-ss', String(t), '-i', src, '-frames:v', '1', '-vf', 'scale=540:-2', '-q:v', '3', dst]);
  return dst;
}

/** 规范化视频：H.264 + AAC，便于浏览器预览与后续合成 */
export async function normalizeVideo(src, dst) {
  const p = await probe(src);
  const args = ['-i', src, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p'];
  if (p.hasAudio) args.push('-c:a', 'aac', '-b:a', '192k');
  args.push('-movflags', '+faststart', dst);
  await ffmpeg(args);
  return probe(dst);
}

/**
 * 叠加花字层
 * layers: [{ png, enable }]  enable 为 ffmpeg 时间表达式，如 'lt(t,0.04)'
 */
export async function composeOverlays({ src, layers, out, hasAudio }) {
  const args = ['-i', src];
  for (const l of layers) args.push('-i', l.png);
  let chain = '';
  let last = '0:v';
  layers.forEach((l, i) => {
    const tag = `v${i + 1}`;
    chain += `[${last}][${i + 1}:v]overlay=0:0:format=auto:enable='${l.enable}'[${tag}];`;
    last = tag;
  });
  chain += `[${last}]format=yuv420p[vout]`;
  args.push('-filter_complex', chain, '-map', '[vout]');
  if (hasAudio) args.push('-map', '0:a:0', '-c:a', 'copy');
  args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-movflags', '+faststart', out);
  await ffmpeg(args);
  return out;
}

/**
 * 按保留区间剪辑（原片时间，单位秒），重新编码保证帧准确
 * 接缝处音频做极短的淡入淡出防止爆音；剪掉结尾时最后淡出 0.15 秒
 */
export async function cutVideo({ src, keeps, out, hasAudio, total }) {
  if (!keeps.length) throw new Error('没有可保留的片段');
  let fc = '';
  const last = keeps.length - 1;
  keeps.forEach(([a, b], i) => {
    const A = a.toFixed(3);
    const B = b.toFixed(3);
    fc += `[0:v]trim=start=${A}:end=${B},setpts=PTS-STARTPTS[v${i}];`;
    if (hasAudio) {
      const len = b - a;
      const fades = [];
      if (a > 0.001) fades.push('afade=t=in:st=0:d=0.03');
      if (b < total - 0.001) {
        const d = i === last ? 0.15 : 0.03;
        fades.push(`afade=t=out:st=${Math.max(0, len - d).toFixed(3)}:d=${d}`);
      }
      fc += `[0:a]atrim=start=${A}:end=${B},asetpts=PTS-STARTPTS${fades.length ? ',' + fades.join(',') : ''}[a${i}];`;
    }
  });
  const ins = keeps.map((_, i) => (hasAudio ? `[v${i}][a${i}]` : `[v${i}]`)).join('');
  fc += `${ins}concat=n=${keeps.length}:v=1:a=${hasAudio ? 1 : 0}[vout]${hasAudio ? '[aout]' : ''}`;
  const args = ['-i', src, '-filter_complex', fc, '-map', '[vout]'];
  if (hasAudio) args.push('-map', '[aout]', '-c:a', 'aac', '-b:a', '192k');
  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out);
  await ffmpeg(args);
  return out;
}

export function fileToDataUrl(file, mime) {
  return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
}

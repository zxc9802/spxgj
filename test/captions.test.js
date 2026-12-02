import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fal } from '@fal-ai/client';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frame-captions-'));
process.env.DATA_DIR = dataDir;
process.env.FAL_KEY = 'test-key';
const { store } = await import('../lib/store.js');
const { ffmpeg } = await import('../lib/media.js');
const { analyze } = await import('../lib/talk.js');
process.on('exit', () => fs.rmSync(dataDir, { recursive: true, force: true }));

test('analysis pairs the spoken captions and their translations at audio timestamps', async (t) => {
  const id = 't_captions';
  const output = path.join(dataDir, 'outputs', id);
  fs.mkdirSync(output);
  await ffmpeg(['-f', 'lavfi', '-i', 'color=s=64x64:r=24', '-f', 'lavfi', '-i', 'anullsrc',
    '-t', '12', '-c:v', 'libx264', '-c:a', 'aac', path.join(output, 'raw.mp4')]);
  store.create({ id, kind: 'talk', status: 'ready', video: { duration: 12, hasAudio: true },
    input: { audios: [{ mode: 'dialogue' }], script: '房子再大，存款再多。', language: 'zh' } });

  t.mock.method(fal.storage, 'upload', async (file) => {
    assert.equal(file.type, 'audio/wav');
    return 'https://example.test/audio.wav';
  });
  t.mock.method(fal, 'subscribe', async (endpoint, { input }) => {
    if (endpoint === 'fal-ai/elevenlabs/speech-to-text/scribe-v2') {
      assert.equal(input.audio_url, 'https://example.test/audio.wav');
      return { data: { language_code: 'zho', words: [
        { type: 'word', start: 2.04, end: 2.84, text: '一切归零。' },
        { type: 'word', start: 2.84, end: 4, text: '人这一辈子活到最后，' },
        { type: 'word', start: 11.24, end: 11.74, text: '认同吗？' },
      ] } };
    }
    assert.equal(endpoint, 'openrouter/router/video');
    assert.match(input.prompt, /"2":"人这一辈子活到最后"/);
    assert.match(input.prompt, /"3":"认同吗"/);
    return { data: { output: JSON.stringify({
      summary: '口播', templates: {},
      translations: { 3: 'Do you agree?', 1: 'It all amounts to nothing.', 2: 'At the end of your life,' },
      subtitles: [{ start: 2.5, end: 3.4, text: '一切归零', trans: 'Everything turns to zero' }],
    }) } };
  });

  await analyze(id);
  assert.equal(store.get(id).analysisError, '');
  assert.deepEqual(store.get(id).overlay.subtitles.items, [
    { start: 2.04, end: 2.84, text: '一切归零', trans: 'It all amounts to nothing.' },
    { start: 2.84, end: 4, text: '人这一辈子活到最后', trans: 'At the end of your life,' },
    { start: 11.24, end: 11.74, text: '认同吗', trans: 'Do you agree?' },
  ]);
  store.flush();
});

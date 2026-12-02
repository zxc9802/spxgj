import assert from 'node:assert/strict';
import test from 'node:test';
import { captionsFromSpeech, remapSubtitles, tidySubtitles } from '../lib/scriptcheck.js';

test('fast captions keep their spoken start times after cleanup and remapping', () => {
  const starts = [0, 0.17, 0.34];
  const segments = ['Keep doing this', 'Think about that', 'Look over here']
    .map((text, i) => ({ start: starts[i], end: starts[i] + 0.13, text }));
  const subtitles = tidySubtitles(segments, 2);
  const saved = remapSubtitles(subtitles, [[0, 2]], [[0, 2]]);

  assert.deepEqual(saved.map((subtitle) => subtitle.start), starts);
  assert.equal(saved[0].end, saved[1].start);
  assert.equal(saved[1].end, saved[2].start);
});

test('uploaded audio captions retain the timestamps on either side of a pause', () => {
  const spoken = [
    { start: 0.2, end: 0.4, text: '我们' },
    { start: 0.4, end: 0.7, text: '开始了' },
    { start: 1.5, end: 1.7, text: '先看' },
    { start: 1.7, end: 2.1, text: '这一点' },
  ];
  assert.deepEqual(captionsFromSpeech(spoken, 'zh'), [
    { start: 0.2, end: 0.7, text: '我们开始了' },
    { start: 1.5, end: 2.1, text: '先看这一点' },
  ]);
});

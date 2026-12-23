import test from 'node:test';
import assert from 'node:assert/strict';
import { OFFLINE_TEXT, playbackProblem } from './playbackProblem.ts';

test('no connection sends the viewer to their downloads, whatever failed', () => {
  assert.deepEqual(playbackProblem(new Error('All providers failed'), false), { text: OFFLINE_TEXT, offline: true });
});

test('the technical error never reaches the viewer', () => {
  for (const e of [new TypeError('Failed to fetch'), new Error('vidsrc: HTTP 503'), 'AbortError: signal', null, new Error('Provider took too long')]) {
    const { text, offline } = playbackProblem(e, true, 'episode');
    assert.equal(offline, false);
    assert.doesNotMatch(text, /fetch|HTTP|vidsrc|Abort|Error|provider/i);
    assert.match(text, /\.$/);
  }
});

test('slow, unreachable and missing are told apart', () => {
  assert.match(playbackProblem(new Error('Lookup took too long'), true).text, /too long/);
  assert.match(playbackProblem(new TypeError('Failed to fetch'), true).text, /connection/);
  assert.match(playbackProblem(new Error('No stream'), true, 'episode').text, /^This episode isn't available/);
});

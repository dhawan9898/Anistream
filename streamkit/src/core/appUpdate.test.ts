import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getUpdateState, holdUpdateInstall, onInstallHoldChange, resetUpdateState, startUpdate, updateInstallerOpened } from './appUpdate.ts';

const update = { version: '2.0', apkUrl: 'https://github.com/x/y/releases/download/v2/a.apk' };

test('a second tap while downloading does not start a second download', async () => {
  resetUpdateState();
  let calls = 0;
  let finish = () => {};
  const install = () => { calls++; return new Promise<void>(resolve => { finish = resolve; }); };
  const first = startUpdate(update, install);
  await startUpdate(update, install);
  assert.equal(calls, 1);
  finish();
  await first;
  assert.deepEqual(getUpdateState(), { phase: 'confirm', version: '2.0' });
});

test('an installer that has to wait says so until it opens', async () => {
  resetUpdateState();
  await startUpdate(update, async (_url, onProgress) => { onProgress(50); return { opened: false }; });
  assert.equal(getUpdateState().phase, 'waiting');
  updateInstallerOpened();
  assert.equal(getUpdateState().phase, 'confirm');
});

test('a failure keeps the reason and can be retried', async () => {
  resetUpdateState();
  await startUpdate(update, async () => { throw new Error('cut short'); });
  assert.deepEqual(getUpdateState(), { phase: 'failed', version: '2.0', message: 'cut short' });
  await startUpdate(update, async () => ({ opened: true }));
  assert.equal(getUpdateState().phase, 'confirm');
});

test('the installer is held until everything that plays has closed', () => {
  const seen: boolean[] = [];
  const stop = onInstallHoldChange(held => seen.push(held));
  const player = holdUpdateInstall();
  const trailer = holdUpdateInstall();
  player();
  player();
  trailer();
  stop();
  assert.deepEqual(seen, [false, true, true, true, false]);
});

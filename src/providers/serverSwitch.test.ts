import test from 'node:test';
import assert from 'node:assert/strict';
import { isServerDisabled, parseDisabledServers, setDisabledServers } from './serverSwitch.ts';

test('remote kill switch: valid hosts only, parent domains cover subdomains', () => {
  const hosts = parseDisabledServers(['Bad.Example', 'http://x.y/', 42, 'ok-host.net']);
  assert.deepEqual(hosts, ['bad.example', 'ok-host.net']);
  setDisabledServers(hosts);
  assert.equal(isServerDisabled('cdn.bad.example'), true);
  assert.equal(isServerDisabled('bad.example'), true);
  assert.equal(isServerDisabled('notbad.example'), false);
  setDisabledServers([]);
  assert.equal(isServerDisabled('bad.example'), false);
  assert.deepEqual(parseDisabledServers('nope'), []);
});

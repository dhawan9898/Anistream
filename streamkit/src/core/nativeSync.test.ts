import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error plain .mjs build script without type declarations
import { syncNative } from '../../android/sync-native.mjs';

test('syncNative stamps the package, copies drawables, and reports drift in check mode', () => {
  const root = mkdtempSync(join(tmpdir(), 'native-'));
  const javaDir = join(root, 'java'), resDir = join(root, 'res');
  const changed = syncNative({ packageName: 'com.example.app', javaDir, resDir });
  assert.ok(changed.length > 10);
  const java = readFileSync(join(javaDir, 'ThumbnailSprites.java'), 'utf8');
  assert.match(java, /^package com\.example\.app;/);
  assert.ok(!java.includes('__APP_PACKAGE__'));
  assert.ok(existsSync(join(resDir, 'drawable', 'ic_play.xml')));
  assert.deepEqual(syncNative({ packageName: 'com.example.app', javaDir, resDir, check: true }), []);
  // Every Java file carries the package line; the drawables do not depend on it.
  const javaFiles = readdirSync(new URL('../../android/java/', import.meta.url)).filter((f: string) => f.endsWith('.java'));
  assert.equal(syncNative({ packageName: 'com.other', javaDir, resDir, check: true }).length, javaFiles.length, 'only the Java files depend on the package');
  assert.match(readFileSync(join(javaDir, 'SubtitleSync.java'), 'utf8'), /^package com\.example\.app;/);
});

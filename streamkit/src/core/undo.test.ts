import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commitRemoval, getPendingRemoval, removeWithUndo, undoRemoval } from './undo.ts';

test('a removal waits, can be undone, and the next one carries it out', () => {
  const done: string[] = [];
  const remove = (key: string) => removeWithUndo({ key, label: key, commit: () => done.push(key) });
  remove('a');
  undoRemoval();
  commitRemoval();
  assert.deepEqual(done, []);
  remove('b');
  remove('c');
  assert.deepEqual(done, ['b']);
  assert.equal(getPendingRemoval()?.key, 'c');
  commitRemoval();
  assert.deepEqual(done, ['b', 'c']);
  assert.equal(getPendingRemoval(), null);
});

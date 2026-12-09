import test from 'node:test';
import assert from 'node:assert/strict';
import { blendRecommendations, seedWeight, trustedRating } from './recommend.ts';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
type M = { id: string; rating?: number; votes?: number };
const keyOf = (m: M) => m.id;

test('finished and recent titles steer more than bounced-off or old ones', () => {
  assert.ok(seedWeight(95, NOW, NOW) > seedWeight(2, NOW, NOW));
  assert.ok(seedWeight(60, NOW - DAY, NOW) > seedWeight(60, NOW - 90 * DAY, NOW));
  assert.ok(seedWeight(2, NOW, NOW) > 0, 'a bounced-off title still counts a little');
  assert.equal(Number.isFinite(seedWeight(NaN, NaN, NOW)), true);
});

test('ratings with few votes are pulled toward the average', () => {
  assert.ok(trustedRating(9.0, 12) < trustedRating(8.2, 20000));
  assert.ok(Math.abs(trustedRating(undefined, undefined) - 0.65) < 1e-9);
});

test('a title several of your shows agree on beats a highly rated one-off', () => {
  const lists = [
    { weight: 1, items: [{ id: 'gem', rating: 9.4, votes: 10 }, { id: 'shared' }] },
    { weight: 1, items: [{ id: 'shared' }, { id: 'x' }] },
    { weight: 1, items: [{ id: 'y' }, { id: 'shared' }] }
  ];
  const out = blendRecommendations<M>(lists, { keyOf, quality: m => trustedRating(m.rating, m.votes) });
  assert.equal(out[0].id, 'shared');
});

test('watched titles are never suggested and a stronger seed leads', () => {
  const lists = [
    { weight: 0.2, items: [{ id: 'from-bounced' }] },
    { weight: 1.5, items: [{ id: 'watched' }, { id: 'from-finished' }] }
  ];
  const out = blendRecommendations<M>(lists, { keyOf, exclude: new Set(['watched']) });
  assert.deepEqual(out.map(m => m.id), ['from-finished', 'from-bounced']);
});

test('empty, zero-weight and duplicate inputs are safe', () => {
  assert.deepEqual(blendRecommendations<M>([], { keyOf }), []);
  assert.deepEqual(blendRecommendations<M>([{ weight: 0, items: [{ id: 'a' }] }], { keyOf }), []);
  const out = blendRecommendations<M>([{ weight: 1, items: [{ id: 'a' }, { id: 'a' }, { id: 'b' }] }], { keyOf, limit: 1 });
  assert.deepEqual(out.map(m => m.id), ['a']);
});

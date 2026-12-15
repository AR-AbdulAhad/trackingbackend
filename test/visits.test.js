import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countVisitIfNew, isServerSentEvent, VISIT_GAP_MS } from '../src/lib/visits.js';

// Minimal in-memory stand-in for prisma.visitor.updateMany with the lastVisitAt condition.
const fakeDb = visitor => ({ visitor: { updateMany: async ({ where, data }) => {
  if (visitor.lastVisitAt >= where.lastVisitAt.lt) return { count: 0 };
  visitor.visitCount += data.visitCount.increment; visitor.lastVisitAt = data.lastVisitAt;
  return { count: 1 };
} } });

test('activity within 30 minutes is the same visit; after a gap it is a new visit, counted once', async () => {
  const now = new Date('2026-12-15T12:00:00Z');
  const v = { visitCount: 1, lastVisitAt: new Date(now - 10 * 60 * 1000) };
  assert.equal(await countVisitIfNew(fakeDb(v), 'id', now), false);
  assert.equal(v.visitCount, 1);
  v.lastVisitAt = new Date(now - VISIT_GAP_MS - 1000);
  const db = fakeDb(v);
  const results = await Promise.all([countVisitIfNew(db, 'id', now), countVisitIfNew(db, 'id', now)]);
  assert.deepEqual(results.sort(), [false, true]);
  assert.equal(v.visitCount, 2);
});

test('date filter uses Danish calendar days, including summer time', async () => {
  const { getDateFilter } = await import('../src/controllers/reports.controller.js');
  const winter = getDateFilter('2026-11-05', '2026-11-12');
  assert.equal(winter.gte.toISOString(), '2026-11-04T23:00:00.000Z');
  assert.equal(winter.lt.toISOString(), '2026-11-12T23:00:00.000Z');
  const summer = getDateFilter('2026-07-01', '2026-07-01');
  assert.equal(summer.gte.toISOString(), '2026-06-30T22:00:00.000Z');
  assert.equal(summer.lt.toISOString(), '2026-07-01T22:00:00.000Z');
});

test('server-sent purchase is not a customer visit; browser events are', () => {
  assert.equal(isServerSentEvent('payment_backend', {}), true);
  assert.equal(isServerSentEvent(undefined, { confirmedPayment: true }), true);
  assert.equal(isServerSentEvent('browser', { clientIp: '1.2.3.4' }), false);
  assert.equal(isServerSentEvent(undefined, {}), false);
});

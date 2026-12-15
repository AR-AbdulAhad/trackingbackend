import { test } from 'node:test';
import assert from 'node:assert/strict';
import { uniqueOrders, saveTrackedOrder, orderIdentity } from '../src/lib/orders.js';

test('screenshot case: one order and 656 DKK, not two and 1312', () => {
  const rows = [1, 2].map(id => ({ id, configurator: 'gradcap', orderRef: 'a95aad03-d03b-4a6a-a8ce-c0d7d7b713d1', status: 'purchased', value: 656 }));
  const result = uniqueOrders(rows);
  assert.equal(result.length, 1);
  assert.equal(result.reduce((sum, row) => sum + row.value, 0), 656);
});
test('different orders with equal amount stay separate; absent references are never guessed', () => {
  assert.equal(uniqueOrders([{ id: 1, value: 656 }, { id: 2, value: 656 }]).length, 2);
  assert.equal(uniqueOrders([{ orderRef: 'A', value: 656 }, { orderRef: 'B', value: 656 }]).length, 2);
  assert.throws(() => orderIdentity({ configurator: 'gradcap' }), /required/);
});
test('source ID enrichment merges aliases and keeps actual order ID', () => {
  assert.equal(orderIdentity({ configurator: 'gradcap', orderRef: 'CAP-1' }), orderIdentity({ configurator: 'gradcap', orderRef: 'CAP-1', sourceOrderId: '1234' }));
  const result = uniqueOrders([{ id: 1, configurator: 'gradcap', orderRef: 'payment-uuid', value: 656 }, { id: 2, configurator: 'gradcap', orderRef: 'payment-uuid', sourceOrderId: '1234', transactionId: 'gradcap:order:1234', value: 656 }]);
  assert.equal(result.length, 1);
  assert.equal(result[0].sourceOrderId, '1234');
});
test('concurrent purchase deliveries use one database unique key across visitor IDs', async () => {
  const rows = new Map(); let id = 0;
  const db = { order: {
    findFirst: async () => null,
    upsert: async ({ where, create, update }) => {
      if (!rows.has(where.transactionId)) rows.set(where.transactionId, { id: ++id, ...create });
      else Object.assign(rows.get(where.transactionId), update);
      return rows.get(where.transactionId);
    },
    updateMany: async () => { throw new Error('Paid orders must not be downgraded'); },
  } };
  await Promise.all(Array.from({ length: 20 }, (_, n) => saveTrackedOrder(db, { visitorId: `visitor-${n}`, configurator: 'gradcap', sourceOrderId: '1234', orderRef: 'CAP-1234', status: 'purchased', value: 656, currency: 'DKK' })));
  assert.equal(rows.size, 1);
  await saveTrackedOrder(db, { visitorId: 'visitor-late', configurator: 'gradcap', sourceOrderId: '1234', orderRef: 'CAP-1234', status: 'cart', value: 1 });
  assert.equal([...rows.values()][0].status, 'purchased');
  assert.equal([...rows.values()][0].value, 656);
});

test('payment session ref rows get the customer order number; confirmed sync adopts the same row', async () => {
  const { attachOrderNumbers } = await import('../src/lib/orders.js');
  const rows = [{ id: 1, configurator: 'gradcap', orderRef: 'a95aad03-d03b-4a6a-a8ce-c0d7d7b713d1', transactionId: 'gradcap:ref:a95aad03-d03b-4a6a-a8ce-c0d7d7b713d1', status: 'purchased', sourceOrderNumber: null }];
  const db = { order: {
    findMany: async ({ where }) => rows.filter(r => where.OR.some(c => (c.orderRef && r.orderRef === c.orderRef) || (c.transactionId && r.transactionId.endsWith(c.transactionId.endsWith)))),
    updateMany: async ({ where, data }) => { let count = 0; rows.forEach(r => { if (where.id.in.includes(r.id)) { Object.assign(r, data); count++; } }); return { count }; },
  } };
  assert.deepEqual(await attachOrderNumbers(db, [{ paymentRef: rows[0].orderRef, orderNumber: 'CAP-1765' }], { dryRun: true }), { matched: 1, updated: 0, unmatched: 0, dryRun: true });
  assert.equal(rows[0].sourceOrderNumber, null);
  const result = await attachOrderNumbers(db, [{ paymentRef: rows[0].orderRef, orderNumber: 'CAP-1765', orderId: '42' }, { paymentRef: 'missing', orderNumber: 'CAP-9' }]);
  assert.deepEqual(result, { matched: 1, updated: 1, unmatched: 1, dryRun: false });
  assert.equal(rows[0].sourceOrderNumber, 'CAP-1765');
  assert.equal(rows[0].sourceOrderId, '42');
});

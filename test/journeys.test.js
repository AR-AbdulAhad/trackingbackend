import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildJourneys } from '../src/lib/journeys.js';

const ev = (designId, eventName, minute, eventParams = {}) => ({
  eventId: `${designId}-${eventName}-${minute}`, designId, eventName, sourceApp: 'gradcap_configurator',
  createdAt: new Date(Date.UTC(2026, 11, 15, 10, minute)), eventParams: { design_id: designId, ...eventParams },
});

test('every plan/category the visitor explored is kept as its own journey', () => {
  const journeys = buildJourneys([
    ev('a', 'configurator_step_view', 1, { step_name: 'KOKARDE', education_type: 'STX', cap_package: 'basic' }),
    ev('a', 'configurator_step_view', 2, { step_name: 'BRODERI' }),
    ev('b', 'configurator_step_view', 5, { step_name: 'KOKARDE', education_type: 'HHX', cap_package: 'luxury' }),
    ev('b', 'begin_checkout', 6),
  ]);
  assert.equal(journeys.length, 2);
  assert.deepEqual(journeys.map(j => j.status), ['checkout_started', 'browsing']); // latest activity first
  assert.equal(journeys[1].educationType, 'STX');
  assert.equal(journeys[1].visitedCount, 2);
  assert.equal(journeys[0].packageType, 'luksus');
});

test('paid journeys come first, earliest order first, with the customer order number', () => {
  const orders = [
    { id: 1, status: 'purchased', orderRef: 'CAP-1', sourceOrderNumber: 'CAP-1', value: 500, currency: 'DKK' },
    { id: 2, status: 'purchased', orderRef: 'CAP-2', sourceOrderNumber: 'CAP-2', value: 700, currency: 'DKK' },
  ];
  const journeys = buildJourneys([
    ev('first', 'configurator_step_view', 1, { step_name: 'KOKARDE' }),
    ev('first', 'purchase', 3, { transaction_id: 'CAP-1', value: 500 }),
    ev('second', 'purchase', 20, { transaction_id: 'CAP-2', value: 700 }),
    ev('later-browse', 'configurator_step_view', 40, { step_name: 'KOKARDE' }),
  ], orders);
  assert.deepEqual(journeys.map(j => j.designId), ['first', 'second', 'later-browse']);
  assert.equal(journeys[0].order.orderNumber, 'CAP-1');
  assert.equal(journeys[0].percentage, 100);
  assert.equal(journeys[1].order.value, 700);
});

test('designs are grouped by the visit they started in; latest visit matches total visits', () => {
  const journeys = buildJourneys([
    ev('a', 'configurator_step_view', 1, { step_name: 'KOKARDE' }),
    ev('b', 'configurator_step_view', 10, { step_name: 'KOKARDE' }), // same visit (gap < 30 min)
    ev('c', 'configurator_step_view', 50, { step_name: 'KOKARDE' }), // new visit (gap 40 min)
    ev('a', 'purchase', 59, { transaction_id: 'X' }), // server purchase is not a visit
  ], [], 7);
  const byDesign = Object.fromEntries(journeys.map(j => [j.designId, j.visitNumber]));
  assert.deepEqual(byDesign, { a: 6, b: 6, c: 7 });
});

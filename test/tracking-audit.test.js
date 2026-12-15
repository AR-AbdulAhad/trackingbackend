import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeEducationType, normalizePackageType } from '../src/lib/constants.js';
import { authorizedPaymentSender } from '../src/lib/confirmedPayment.js';
test('GUX and all four package names are accepted', () => {
  assert.equal(normalizeEducationType('gux'), 'GUX');
  for (const name of ['basic', 'standard', 'luxury', 'premium']) assert.ok(normalizePackageType(name));
  assert.equal(normalizePackageType('luxury'), 'luksus');
});
test('public callers cannot assert confirmed payment', () => {
  const secret = 'x'.repeat(40);
  assert.equal(authorizedPaymentSender(undefined, secret), false);
  assert.equal(authorizedPaymentSender('Bearer bad', secret), false);
  assert.equal(authorizedPaymentSender(`Bearer ${secret}`, undefined), false);
  assert.equal(authorizedPaymentSender(`Bearer ${secret}`, secret), true);
});

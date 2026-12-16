import { test } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import {
  generateSecret, verifyTotp, hotp, base32Decode, encryptSecret, decryptSecret,
  generateBackupCodes, consumeBackupCode, countBackupCodes,
} from '../src/lib/totp.js';
import { requireAdmin } from '../src/controllers/auth.controller.js';

test('RFC 6238 vector, current code accepted once, wrong code rejected', () => {
  // RFC 4226 test secret "12345678901234567890", counter 1 -> 287082
  assert.equal(hotp(Buffer.from('12345678901234567890'), 1), '287082');
  const secret = generateSecret();
  const now = hotp(base32Decode(secret), Math.floor(Date.now() / 1000 / 30));
  assert.equal(verifyTotp(secret, now, 'test:1'), true);
  assert.equal(verifyTotp(secret, now, 'test:1'), false, 'replay rejected');
  assert.equal(verifyTotp(secret, '000000'), now === '000000');
});

test('secrets are encrypted at rest; backup codes work once', () => {
  const enc = encryptSecret('ABC');
  assert.notEqual(enc, 'ABC');
  assert.equal(decryptSecret(enc), 'ABC');
  const { plain, stored } = generateBackupCodes(8);
  assert.equal(countBackupCodes(stored), 8);
  const first = consumeBackupCode(stored, plain[0]);
  assert.equal(first.ok, true);
  assert.equal(countBackupCodes(first.stored), 7);
  assert.equal(consumeBackupCode(first.stored, plain[0]).ok, false);
});

test('the 5-minute 2FA token cannot be used as a dashboard session', () => {
  const secret = process.env.JWT_SECRET || 'fallback_secret';
  const run = token => {
    let status = 200, nextCalled = false;
    const res = { status(code) { status = code; return this; }, json() { return this; } };
    requireAdmin({ headers: { authorization: `Bearer ${token}` } }, res, () => { nextCalled = true; });
    return { status, nextCalled };
  };
  assert.deepEqual(run(jwt.sign({ id: 1, purpose: 'mfa' }, secret)), { status: 401, nextCalled: false });
  assert.deepEqual(run(jwt.sign({ id: 1, role: 'ADMIN' }, secret)), { status: 200, nextCalled: true });
});

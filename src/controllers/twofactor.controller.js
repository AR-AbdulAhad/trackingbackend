// Two-factor authentication for dashboard admins. Same flow as the Cap admin:
// authenticator apps (several per admin), 8 one-time backup codes, password needed to remove/disable.
import bcrypt from 'bcryptjs';
import QRCode from 'qrcode';
import { prisma } from '../lib/prisma.js';
import * as rateLimit from '../lib/rateLimit.js';
import {
  generateSecret, verifyTotp, buildOtpAuthUrl, encryptSecret, decryptSecret,
  generateBackupCodes, consumeBackupCode, countBackupCodes,
} from '../lib/totp.js';

const adminIdOf = req => BigInt(req.admin.id);

const checkPassword = async (adminId, password) => {
  const admin = await prisma.adminUser.findUnique({ where: { id: adminId } });
  if (!admin || !password) return null;
  return (await bcrypt.compare(String(password), admin.passwordHash)) ? admin : null;
};

const deviceDto = d => ({
  id: Number(d.id), name: d.name, verified: d.verified, createdAt: d.createdAt, lastUsedAt: d.lastUsedAt,
});

/** Code from any verified authenticator, or an unused backup code. Returns { ok, backupStored }. */
export const verifyAdminCode = async (admin, code, purpose) => {
  const clean = String(code || '').trim();
  if (/^\d{6}$/.test(clean.replace(/\s+/g, ''))) {
    const devices = await prisma.adminAuthenticator.findMany({ where: { adminId: admin.id, verified: true } });
    for (const d of devices) {
      let secret;
      try { secret = decryptSecret(d.secretEnc); } catch { continue; }
      if (verifyTotp(secret, clean, `${purpose}:${d.id}`)) {
        prisma.adminAuthenticator.update({ where: { id: d.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
        return { ok: true };
      }
    }
    return { ok: false };
  }
  const result = consumeBackupCode(admin.backupCodes, clean);
  return result.ok ? { ok: true, backupStored: result.stored } : { ok: false };
};

export const getStatus = async (req, res) => {
  try {
    const adminId = adminIdOf(req);
    const admin = await prisma.adminUser.findUnique({ where: { id: adminId } });
    const devices = await prisma.adminAuthenticator.findMany({ where: { adminId, verified: true }, orderBy: { createdAt: 'asc' } });
    res.json({
      enabled: !!admin?.twoFactorEnabled && devices.length > 0,
      authenticators: devices.map(deviceDto),
      backupCodesRemaining: countBackupCodes(admin?.backupCodes),
    });
  } catch (err) {
    console.error('2FA status error:', err);
    res.status(500).json({ error: 'Could not load 2FA status' });
  }
};

/** Step 1: pending authenticator + QR code + manual key. */
export const setup = async (req, res) => {
  try {
    const adminId = adminIdOf(req);
    const name = String(req.body?.name || '').trim().slice(0, 60) || 'Authenticator';
    const admin = await prisma.adminUser.findUnique({ where: { id: adminId } });
    if (!admin) return res.status(404).json({ error: 'Admin not found' });

    await prisma.adminAuthenticator.deleteMany({ where: { adminId, verified: false } });
    const count = await prisma.adminAuthenticator.count({ where: { adminId, verified: true } });
    if (count >= 10) return res.status(400).json({ error: 'Maximum of 10 authenticator devices reached' });

    const secret = generateSecret();
    const row = await prisma.adminAuthenticator.create({ data: { adminId, name, secretEnc: encryptSecret(secret), verified: false } });
    const otpauthUrl = buildOtpAuthUrl({ secret, accountName: admin.email });
    const qrDataUrl = await QRCode.toDataURL(otpauthUrl, { margin: 1, width: 240 });
    res.json({ id: Number(row.id), name: row.name, secret, otpauthUrl, qrDataUrl });
  } catch (err) {
    console.error('2FA setup error:', err);
    res.status(500).json({ error: 'Could not start 2FA setup' });
  }
};

/** Step 2: confirm with a code. The first device enables 2FA and returns backup codes. */
export const verifySetup = async (req, res) => {
  try {
    const adminId = adminIdOf(req);
    const limit = rateLimit.hit(`mfasetup:${adminId}`, 10, 10 * 60 * 1000);
    if (!limit.allowed) return res.status(429).json({ error: 'Too many attempts. Try again later.' });

    const id = Number.parseInt(req.body?.id, 10);
    if (!Number.isFinite(id)) return res.status(400).json({ error: 'Setup session not found. Start again.' });
    const device = await prisma.adminAuthenticator.findFirst({ where: { id: BigInt(id), adminId, verified: false } });
    if (!device) return res.status(404).json({ error: 'Setup session not found. Start again.' });

    if (!verifyTotp(decryptSecret(device.secretEnc), req.body?.code, `setup:${device.id}`)) {
      return res.status(400).json({ error: 'Invalid code. Check the time on your phone and try again.' });
    }

    await prisma.adminAuthenticator.update({ where: { id: device.id }, data: { verified: true, lastUsedAt: new Date() } });
    const admin = await prisma.adminUser.findUnique({ where: { id: adminId } });
    let backupCodes = null;
    if (!admin.twoFactorEnabled) {
      const gen = generateBackupCodes(8);
      backupCodes = gen.plain;
      await prisma.adminUser.update({ where: { id: adminId }, data: { twoFactorEnabled: true, backupCodes: gen.stored } });
    }
    res.json({ message: 'Authenticator added', backupCodes });
  } catch (err) {
    console.error('2FA verify error:', err);
    res.status(500).json({ error: 'Could not verify code' });
  }
};

export const removeAuthenticator = async (req, res) => {
  try {
    const adminId = adminIdOf(req);
    if (!(await checkPassword(adminId, req.body?.password))) return res.status(400).json({ error: 'Password is incorrect' });

    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.status(404).json({ error: 'Device not found' });
    const device = await prisma.adminAuthenticator.findFirst({ where: { id: BigInt(id), adminId } });
    if (!device) return res.status(404).json({ error: 'Device not found' });

    await prisma.adminAuthenticator.delete({ where: { id: device.id } });
    const remaining = await prisma.adminAuthenticator.count({ where: { adminId, verified: true } });
    if (remaining === 0) await prisma.adminUser.update({ where: { id: adminId }, data: { twoFactorEnabled: false, backupCodes: null } });
    res.json({ message: 'Device removed', twoFactorEnabled: remaining > 0 });
  } catch (err) {
    console.error('2FA remove error:', err);
    res.status(500).json({ error: 'Could not remove device' });
  }
};

/** Needs password AND a current code (or backup code), so a stolen session cannot turn 2FA off. */
export const disable = async (req, res) => {
  try {
    const adminId = adminIdOf(req);
    const admin = await checkPassword(adminId, req.body?.password);
    if (!admin) return res.status(400).json({ error: 'Password is incorrect' });
    const limit = rateLimit.hit(`mfadisable:${adminId}`, 6, 10 * 60 * 1000);
    if (!limit.allowed) return res.status(429).json({ error: 'Too many attempts. Try again later.' });

    const { ok } = await verifyAdminCode(admin, req.body?.code, 'disable');
    if (!ok) return res.status(400).json({ error: 'Invalid verification code' });

    await prisma.adminAuthenticator.deleteMany({ where: { adminId } });
    await prisma.adminUser.update({ where: { id: adminId }, data: { twoFactorEnabled: false, backupCodes: null } });
    res.json({ message: 'Two-factor authentication disabled' });
  } catch (err) {
    console.error('2FA disable error:', err);
    res.status(500).json({ error: 'Could not disable 2FA' });
  }
};

export const regenerateBackupCodes = async (req, res) => {
  try {
    const adminId = adminIdOf(req);
    const admin = await checkPassword(adminId, req.body?.password);
    if (!admin) return res.status(400).json({ error: 'Password is incorrect' });
    if (!admin.twoFactorEnabled) return res.status(400).json({ error: 'Enable two-factor authentication first' });

    const gen = generateBackupCodes(8);
    await prisma.adminUser.update({ where: { id: adminId }, data: { backupCodes: gen.stored } });
    res.json({ backupCodes: gen.plain });
  } catch (err) {
    console.error('2FA backup codes error:', err);
    res.status(500).json({ error: 'Could not create backup codes' });
  }
};

/** Super admin: remove all authenticators of another admin (lost phone). */
export const adminReset2fa = async (req, res) => {
  try {
    if (req.admin.role !== 'SUPERADMIN') return res.status(403).json({ error: 'Only a Super Admin can reset 2FA' });
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.status(404).json({ error: 'User not found' });
    const target = await prisma.adminUser.findUnique({ where: { id: BigInt(id) } });
    if (!target) return res.status(404).json({ error: 'User not found' });
    await prisma.adminAuthenticator.deleteMany({ where: { adminId: target.id } });
    await prisma.adminUser.update({ where: { id: target.id }, data: { twoFactorEnabled: false, backupCodes: null } });
    res.json({ message: `Two-factor authentication reset for ${target.email}` });
  } catch (err) {
    console.error('2FA admin reset error:', err);
    res.status(500).json({ error: 'Could not reset 2FA' });
  }
};

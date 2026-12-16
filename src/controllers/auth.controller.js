import { prisma } from '../lib/prisma.js';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import * as rateLimit from '../lib/rateLimit.js';
import { verifyAdminCode } from './twofactor.controller.js';

const JWT_SECRET = () => process.env.JWT_SECRET || 'fallback_secret';

/** The real dashboard session: same token and response shape the dashboard already expects. */
const sessionResponse = (admin) => {
  // profilePhoto is not in the JWT payload, to prevent 431 Request Header Fields Too Large
  const token = jwt.sign(
    { id: Number(admin.id), email: admin.email, displayName: admin.displayName, role: admin.role, pageAccess: admin.pageAccess },
    JWT_SECRET(),
    { expiresIn: '1d' }
  );
  return {
    token,
    admin: {
      id: Number(admin.id),
      email: admin.email,
      displayName: admin.displayName || 'Admin',
      profilePhoto: admin.profilePhoto,
      role: admin.role,
      pageAccess: admin.pageAccess,
      twoFactorEnabled: !!admin.twoFactorEnabled,
    },
  };
};

export const login = async (req, res) => {
  const email = String(req.body?.email || '').trim();
  const password = req.body?.password;

  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  try {
    const limitKey = `login:${req.ip || 'unknown'}:${email.toLowerCase()}`;
    const limit = rateLimit.hit(limitKey, 10, 15 * 60 * 1000);
    if (!limit.allowed) {
      return res.status(429).json({ error: `Too many login attempts. Try again in ${Math.ceil(limit.retryAfterSec / 60)} minute(s).` });
    }

    const admin = await prisma.adminUser.findUnique({ where: { email } });
    if (!admin) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const isValid = await bcrypt.compare(String(password), admin.passwordHash);
    if (!isValid) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    rateLimit.reset(limitKey);

    // 2FA enabled: the password is only step one.
    if (admin.twoFactorEnabled) {
      const deviceCount = await prisma.adminAuthenticator.count({ where: { adminId: admin.id, verified: true } });
      if (deviceCount > 0) {
        const mfaToken = jwt.sign({ id: Number(admin.id), purpose: 'mfa' }, JWT_SECRET(), { expiresIn: '5m' });
        return res.json({ requires2FA: true, mfaToken });
      }
    }

    res.json(sessionResponse(admin));
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

/** Step two of login: authenticator code or a one-time backup code. */
export const login2fa = async (req, res) => {
  const { mfaToken, code } = req.body || {};
  if (!mfaToken || !code) return res.status(400).json({ error: 'Verification code is required' });

  let decoded;
  try {
    decoded = jwt.verify(mfaToken, JWT_SECRET());
  } catch {
    return res.status(401).json({ error: 'Verification expired. Please sign in again.', expired: true });
  }
  if (decoded.purpose !== 'mfa') return res.status(401).json({ error: 'Invalid verification session' });

  try {
    const limit = rateLimit.hit(`mfa:${decoded.id}`, 6, 10 * 60 * 1000);
    if (!limit.allowed) {
      return res.status(429).json({ error: `Too many wrong codes. Try again in ${Math.ceil(limit.retryAfterSec / 60)} minute(s).` });
    }

    const admin = await prisma.adminUser.findUnique({ where: { id: BigInt(decoded.id) } });
    if (!admin) return res.status(401).json({ error: 'Invalid verification session' });

    const { ok, backupStored } = await verifyAdminCode(admin, code, 'login');
    if (!ok) return res.status(401).json({ error: 'Invalid verification code' });
    if (backupStored) await prisma.adminUser.update({ where: { id: admin.id }, data: { backupCodes: backupStored } });

    rateLimit.reset(`mfa:${decoded.id}`);
    res.json(sessionResponse(admin));
  } catch (error) {
    console.error('2FA login error:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

export const requireAdmin = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const secret = process.env.JWT_SECRET || 'fallback_secret';
    const decoded = jwt.verify(token, secret);
    // The 5-minute token between password and 2FA code is not a dashboard session.
    if (decoded.purpose) return res.status(401).json({ error: 'Invalid token' });
    req.admin = decoded;
    next();
  } catch (error) {
    return res.status(401).json({ error: 'Invalid token' });
  }
};

export const getMe = async (req, res) => {
  try {
    const admin = await prisma.adminUser.findUnique({ where: { id: BigInt(req.admin.id) } });
    if (!admin) {
      return res.status(404).json({ error: 'Admin not found' });
    }
    res.json({
      id: Number(admin.id),
      email: admin.email,
      displayName: admin.displayName || 'Admin',
      profilePhoto: admin.profilePhoto,
      role: admin.role,
      pageAccess: admin.pageAccess,
      twoFactorEnabled: !!admin.twoFactorEnabled
    });
  } catch (error) {
    console.error('getMe error:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

export const updateProfile = async (req, res) => {
  const { displayName, profilePhoto, currentPassword, newPassword } = req.body;
  const adminId = BigInt(req.admin.id);

  try {
    const admin = await prisma.adminUser.findUnique({ where: { id: adminId } });
    if (!admin) return res.status(404).json({ error: 'Admin not found' });

    const updateData = {};
    if (displayName !== undefined) updateData.displayName = displayName;
    if (profilePhoto !== undefined) updateData.profilePhoto = profilePhoto;

    if (newPassword) {
      if (!currentPassword) return res.status(400).json({ error: 'Current password required' });
      const isValid = await bcrypt.compare(currentPassword, admin.passwordHash);
      if (!isValid) return res.status(401).json({ error: 'Current password is incorrect' });
      updateData.passwordHash = await bcrypt.hash(newPassword, 10);
    }

    const updated = await prisma.adminUser.update({
      where: { id: adminId },
      data: updateData,
    });

    res.json(sessionResponse(updated));
  } catch (error) {
    console.error('Profile update error:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

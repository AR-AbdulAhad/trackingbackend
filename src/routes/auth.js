import { Router } from 'express';
import { login, login2fa, updateProfile, requireAdmin, getMe } from '../controllers/auth.controller.js';
import * as twoFactor from '../controllers/twofactor.controller.js';

const router = Router();

router.post('/login', login);
router.post('/login/2fa', login2fa);
router.get('/me', requireAdmin, getMe);
router.put('/profile', requireAdmin, updateProfile);

router.get('/2fa/status', requireAdmin, twoFactor.getStatus);
router.post('/2fa/setup', requireAdmin, twoFactor.setup);
router.post('/2fa/verify', requireAdmin, twoFactor.verifySetup);
router.post('/2fa/authenticators/:id/remove', requireAdmin, twoFactor.removeAuthenticator);
router.post('/2fa/disable', requireAdmin, twoFactor.disable);
router.post('/2fa/backup-codes', requireAdmin, twoFactor.regenerateBackupCodes);

export default router;

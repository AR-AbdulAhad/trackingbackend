import { Router } from 'express';
import { listUsers, createUser, updateUserRole, deleteUser } from '../controllers/user.controller.js';
import { requireAdmin } from '../controllers/auth.controller.js';
import { adminReset2fa } from '../controllers/twofactor.controller.js';

const router = Router();

router.use(requireAdmin); // All user mgmt routes require auth

router.get('/', listUsers);
router.post('/', createUser);
router.put('/:id/role', updateUserRole);    // legacy
router.put('/:id/access', updateUserRole);  // new — role + pageAccess
router.delete('/:id', deleteUser);
router.post('/:id/reset-2fa', adminReset2fa); // Super Admin only (checked in the controller)

export default router;

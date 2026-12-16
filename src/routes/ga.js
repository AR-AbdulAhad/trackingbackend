import { Router } from 'express';
import {
  getStatus,
  getRealtime,
  getSummary,
  getReport,
  getAuthUrlController,
  connectGoogle,
  oauthCallback,
  disconnectGAController,
} from '../controllers/ga.controller.js';
import { cachedReport } from '../lib/responseCache.js';

const router = Router();

router.get('/status', getStatus);
router.get('/auth-url', getAuthUrlController);
router.get('/connect', connectGoogle);
router.get('/callback', oauthCallback);
router.post('/disconnect', disconnectGAController);
// Google's API takes 1-3 s per call: serve the last answer at once and refresh it in the background.
router.get('/realtime', cachedReport(getRealtime, { freshMs: 15 * 1000, maxStaleMs: 2 * 60 * 1000 }));
router.get('/summary', cachedReport(getSummary, { freshMs: 60 * 1000, maxStaleMs: 30 * 60 * 1000 }));
router.get('/report', cachedReport(getReport, { freshMs: 60 * 1000, maxStaleMs: 30 * 60 * 1000 }));

export default router;

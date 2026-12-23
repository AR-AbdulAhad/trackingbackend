import { Router } from 'express';
import { requireAdmin } from '../controllers/auth.controller.js';
import {
  getAudienceOverview,
  getConfiguratorFunnel,
  getExitPoints,
  getJourneySummary,
  getConversionRates,
  getEntryRate,
  getAudienceGrowth,
  getExecutiveSummary,
  getVisitors,
  getWebsiteOverview,
} from '../controllers/reports.controller.js';
import { cachedReport } from '../lib/responseCache.js';

const router = Router();
router.use(requireAdmin);

router.get('/audience-overview', cachedReport(getAudienceOverview));
router.get('/configurator-funnel', cachedReport(getConfiguratorFunnel));
router.get('/exit-points', cachedReport(getExitPoints));
router.get('/journey-summary', cachedReport(getJourneySummary));
router.get('/conversion-rates', cachedReport(getConversionRates));
router.get('/entry-rate', cachedReport(getEntryRate));
router.get('/audience-growth', cachedReport(getAudienceGrowth));
router.get('/executive-summary', cachedReport(getExecutiveSummary));
router.get('/visitors', cachedReport(getVisitors));
router.get('/website-overview', cachedReport(getWebsiteOverview));

export default router;


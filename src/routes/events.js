import { Router } from 'express';
import { authorizedPaymentSender } from '../lib/confirmedPayment.js';
import { processTrackEvent, trackEvent } from '../controllers/events.controller.js';
import { trackAnonymousEvent } from '../controllers/anonymous.controller.js';

const router = Router();

router.post('/track', trackEvent);
// Cookieless, anonymous events (analytics cookies denied): no visitor, no ids, no IP.
router.post('/anonymous', trackAnonymousEvent);
router.post('/confirmed-purchase', async (req, res) => {
  if (!authorizedPaymentSender(req.headers.authorization, process.env.PAYMENT_TRACKING_TOKEN)) return res.status(401).json({ error: 'Unauthorized' });
  const { visitorId, eventParams, consent: rawConsent } = req.body || {};
  // Consent captured in the browser at checkout; only explicit grants are honoured.
  const consent = Object.fromEntries(['analytics_storage', 'ad_storage', 'ad_user_data', 'ad_personalization'].map(key => [key, rawConsent?.[key] === 'granted' ? 'granted' : 'denied']));
  if (!/^[0-9a-f-]{36}$/i.test(visitorId || '') || !eventParams?.transaction_id || !Number.isFinite(eventParams.value) || eventParams.value < 0 || !/^[A-Z]{3}$/.test(eventParams.currency || '')) return res.status(400).json({ error: 'Invalid confirmed purchase' });
  try {
    const result = await processTrackEvent({ visitorId, eventName: 'purchase', sourceApp: 'gradcap_configurator', analyticsOwner: 'payment_backend', consent, eventParams: { ...eventParams, event_id: `purchase:${eventParams.transaction_id}` } }, { confirmedPayment: true });
    res.json(result);
  } catch (error) { console.error('Confirmed purchase sync failed:', error.message); res.status(500).json({ error: 'Purchase sync failed' }); }
});

export default router;

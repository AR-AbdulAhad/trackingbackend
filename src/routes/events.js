import { Router } from 'express';
import { authorizedPaymentSender } from '../lib/confirmedPayment.js';
import { processTrackEvent, trackEvent } from '../controllers/events.controller.js';

const router = Router();

router.post('/track', trackEvent);
router.post('/confirmed-purchase', async (req, res) => {
  if (!authorizedPaymentSender(req.headers.authorization, process.env.PAYMENT_TRACKING_TOKEN)) return res.status(401).json({ error: 'Unauthorized' });
  const { visitorId, eventParams } = req.body || {};
  if (!/^[0-9a-f-]{36}$/i.test(visitorId || '') || !eventParams?.transaction_id || !Number.isFinite(eventParams.value) || eventParams.value < 0 || !/^[A-Z]{3}$/.test(eventParams.currency || '')) return res.status(400).json({ error: 'Invalid confirmed purchase' });
  try {
    const result = await processTrackEvent({ visitorId, eventName: 'purchase', sourceApp: 'gradcap_configurator', analyticsOwner: 'payment_backend', eventParams: { ...eventParams, event_id: `purchase:${eventParams.transaction_id}` } }, { confirmedPayment: true });
    res.json(result);
  } catch (error) { console.error('Confirmed purchase sync failed:', error.message); res.status(500).json({ error: 'Purchase sync failed' }); }
});

export default router;

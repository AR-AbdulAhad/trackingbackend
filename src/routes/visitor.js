import { authorizedPaymentSender } from '../lib/confirmedPayment.js';
import { Router } from 'express';
import { attachOrderNumbers } from '../lib/orders.js';
import { prisma } from '../lib/prisma.js';
import { identifyVisitor, getVisitor, updateVisitorOrderData, getVisitorOrderData } from '../controllers/visitor.controller.js';

const router = Router();
const confirmedSender = (req, res, next) => {
  if (!authorizedPaymentSender(req.headers.authorization, process.env.PAYMENT_TRACKING_TOKEN)) return res.status(401).json({ error: 'Unauthorized' });
  next();
};

router.post('/identify', identifyVisitor);
router.post('/order-data', confirmedSender, updateVisitorOrderData);
router.post('/order', confirmedSender, updateVisitorOrderData);
router.post('/getVisitorOrderData', confirmedSender, getVisitorOrderData);
router.put('/order-data', confirmedSender, updateVisitorOrderData);
// Payment backend backfill: map payment session IDs to the order number the customer saw.
router.post('/order-numbers', confirmedSender, async (req, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 500) : null;
  if (!items) return res.status(400).json({ error: 'items array required' });
  try {
    res.json(await attachOrderNumbers(prisma, items, { dryRun: req.body.dryRun === true }));
  } catch (error) {
    console.error('Order number backfill failed:', error.message);
    res.status(500).json({ error: 'Backfill failed' });
  }
});
router.get('/:visitorId', getVisitor);
    
export default router;

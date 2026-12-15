import { authorizedPaymentSender } from '../lib/confirmedPayment.js';
import { Router } from 'express';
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
router.get('/:visitorId', getVisitor);
    
export default router;

// A new visit starts after 30 minutes without activity (same session rule as GA4).
export const VISIT_GAP_MS = 30 * 60 * 1000;

// Events the visitor did not actively cause (sent when a page is left). They do not start a visit.
export const PASSIVE_EVENTS = new Set(['page_engagement']);

// Atomic: only the first request after the gap matches the lastVisitAt condition,
// so parallel events from one page load cannot count the same visit twice.
export async function countVisitIfNew(db, visitorId, now = new Date()) {
  const result = await db.visitor.updateMany({
    where: { visitorId, lastVisitAt: { lt: new Date(now.getTime() - VISIT_GAP_MS) } },
    data: { visitCount: { increment: 1 }, isReturning: true, lastVisitAt: now },
  });
  return result.count > 0;
}

// Events delivered by our own servers (e.g. the payment backend's confirmed purchase) must not
// count as a visit or move lastVisitAt: the customer was not on the site at that moment.
export function isServerSentEvent(analyticsOwner, context = {}) {
  return Boolean(context.confirmedPayment) || analyticsOwner === 'payment_backend';
}

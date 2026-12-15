// A new visit starts after 30 minutes without activity (same session rule as GA4).
export const VISIT_GAP_MS = 30 * 60 * 1000;

// Atomic: only the first request after the gap matches the lastVisitAt condition,
// so parallel events from one page load cannot count the same visit twice.
export async function countVisitIfNew(db, visitorId, now = new Date()) {
  const result = await db.visitor.updateMany({
    where: { visitorId, lastVisitAt: { lt: new Date(now.getTime() - VISIT_GAP_MS) } },
    data: { visitCount: { increment: 1 }, isReturning: true, lastVisitAt: now },
  });
  return result.count > 0;
}

import { DEFAULT_CONFIGURATOR_STEPS, normalizeStepName, normalizeEducationType, normalizePackageType } from './constants.js';

// One journey = one configurator design (design_id). The cap configurator starts a new
// design_id whenever the visitor switches education/package, so every plan/category a
// visitor explored is kept as its own record instead of overwriting the previous one.
const STEP_EVENTS = new Set(['configurator_step_view']);
const CHECKOUT_EVENTS = new Set(['begin_checkout', 'checkout_started', 'add_to_cart']);
const PURCHASE_EVENTS = new Set(['purchase', 'purchase_completed']);
const TIMELINE_LIMIT = 200;

const ts = value => new Date(value || 0).getTime();
const num = value => (value === null || value === undefined || value === '' || Number.isNaN(Number(value)) ? null : Number(value));
const text = value => (value === null || value === undefined || String(value).trim() === '' ? null : String(value).trim());

function findOrder(orders, params) {
  const keys = [params.transaction_id, params.order_number, params.order_ref, params.order_id].map(text).filter(Boolean);
  if (!keys.length) return null;
  return orders.find(order => order.status === 'purchased' && keys.some(key =>
    key === text(order.sourceOrderNumber) || key === text(order.orderRef) || key === text(order.sourceOrderId))) || null;
}

export function buildJourneys(occurrences = [], orders = []) {
  const groups = new Map();
  for (const occ of [...occurrences].sort((a, b) => ts(a.createdAt) - ts(b.createdAt))) {
    const params = occ.eventParams && typeof occ.eventParams === 'object' ? occ.eventParams : {};
    const key = text(occ.designId) || text(params.design_id);
    if (!key) continue; // events without a design belong to no configurator journey
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...occ, eventParams: params });
  }

  const journeys = [];
  for (const [designId, events] of groups) {
    const allStepsRaw = events.map(e => e.eventParams.all_steps).find(s => Array.isArray(s) && s.length);
    const allSteps = allStepsRaw ? [...new Set(allStepsRaw.map(normalizeStepName).filter(Boolean))] : DEFAULT_CONFIGURATOR_STEPS;
    const visited = [];
    const seen = new Set();
    const addStep = step => {
      const name = normalizeStepName(step);
      if (name && !seen.has(name)) { seen.add(name); visited.push(name); }
    };

    let educationType = null, packageType = null, market = null, sourceApp = null;
    let lastStep = null, totalTime = 0, checkoutAt = null, purchaseEvent = null, completed = false, abandoned = null;

    for (const event of events) {
      const p = event.eventParams;
      educationType = normalizeEducationType(p.education_type || p.program) || educationType;
      packageType = normalizePackageType(p.cap_package || p.package) || packageType;
      market = text(p.market) || market;
      sourceApp = event.sourceApp || sourceApp;
      if (Array.isArray(p.visited_steps)) p.visited_steps.forEach(addStep);
      if (STEP_EVENTS.has(event.eventName)) { addStep(p.step_name); lastStep = normalizeStepName(p.step_name) || lastStep; }
      totalTime = Math.max(totalTime, num(p.total_time_spent) || 0);
      if (event.eventName === 'configurator_completed') completed = true;
      if (event.eventName === 'configurator_abandoned') { abandoned = event; lastStep = normalizeStepName(p.last_step) || lastStep; }
      if (CHECKOUT_EVENTS.has(event.eventName) && !checkoutAt) checkoutAt = event.createdAt;
      if (PURCHASE_EVENTS.has(event.eventName) && !purchaseEvent) purchaseEvent = event;
    }

    const order = purchaseEvent ? findOrder(orders, purchaseEvent.eventParams) : null;
    const purchased = Boolean(purchaseEvent);
    const skipped = allSteps.filter(step => !seen.has(normalizeStepName(step)));
    const totalSteps = allSteps.length || 9;
    const percentage = purchased ? 100 : Math.min(100, Math.round((visited.length / totalSteps) * 100));
    const status = purchased ? 'purchased' : checkoutAt ? 'checkout_started' : completed ? 'completed' : abandoned ? 'abandoned' : 'browsing';

    journeys.push({
      designId,
      status,
      educationType,
      packageType,
      market,
      sourceApp,
      startedAt: events[0].createdAt,
      lastActivityAt: events[events.length - 1].createdAt,
      purchasedAt: purchaseEvent?.createdAt || null,
      checkoutAt,
      totalSteps,
      percentage,
      visitedSteps: visited,
      skippedSteps: skipped,
      visitedCount: visited.length,
      skippedCount: skipped.length,
      lastStep: lastStep || visited[visited.length - 1] || null,
      totalTimeSpent: totalTime,
      eventCount: events.length,
      order: purchased ? {
        id: order?.id ?? null,
        orderNumber: text(order?.sourceOrderNumber) || text(purchaseEvent.eventParams.order_number) || text(purchaseEvent.eventParams.transaction_id) || text(order?.orderRef),
        sourceOrderId: text(order?.sourceOrderId) || text(purchaseEvent.eventParams.order_id),
        value: order?.value ?? num(purchaseEvent.eventParams.value),
        currency: order?.currency || purchaseEvent.eventParams.currency || 'DKK',
      } : null,
      events: events.slice(-TIMELINE_LIMIT).map(e => ({
        id: e.eventId, eventName: e.eventName, sourceApp: e.sourceApp, createdAt: e.createdAt, eventParams: e.eventParams,
      })),
    });
  }

  // Paid journeys first (earliest order first), then unpaid ones by most recent activity.
  return journeys.sort((a, b) => {
    if (a.purchasedAt && b.purchasedAt) return ts(a.purchasedAt) - ts(b.purchasedAt);
    if (a.purchasedAt) return -1;
    if (b.purchasedAt) return 1;
    return ts(b.lastActivityAt) - ts(a.lastActivityAt);
  });
}

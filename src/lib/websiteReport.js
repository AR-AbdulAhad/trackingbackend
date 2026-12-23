// studentlife.dk (WordPress) report for Marketing and Customer Journey: who came to the website,
// what they looked at and did, where they came from, and how many went on to the configurator,
// to checkout and to a purchase.
import { trafficSource, CONFIGURATOR_APPS } from './siteActivity.js';

export const WEBSITE_EVENTS = ['page_view', 'page_engagement', 'configurator_entry_click', 'package_popup_opened',
  'program_selected', 'contact_click', 'outbound_click', 'form_submit', 'file_download'];
const ANONYMOUS = 'anonymous';
const MAX_ROWS = 200000;
const ts = value => new Date(value || 0).getTime();

const chunks = (list, size = 1000) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
async function inChunks(ids, query) {
  const out = [];
  for (const part of chunks(ids)) out.push(...await query(part));
  return out;
}

// Pure: turns website events + what those visitors did afterwards into the report.
export function summarizeWebsite({ events = [], progress = [], checkouts = [], purchases = [] }) {
  const pageViews = events.filter(e => e.eventName === 'page_view');
  const identified = new Set(pageViews.filter(e => e.visitorId !== ANONYMOUS).map(e => e.visitorId));
  const anonymousViews = pageViews.filter(e => e.visitorId === ANONYMOUS);

  // Time on page: longest engagement report per page load.
  const engaged = new Map();
  for (const e of events) {
    if (e.eventName !== 'page_engagement') continue;
    const id = e.eventParams?.page_view_id;
    const secs = Number(e.eventParams?.engaged_seconds);
    if (id && Number.isFinite(secs)) engaged.set(id, Math.max(engaged.get(id) || 0, secs));
  }

  const pages = new Map();
  const sources = new Map();
  for (const e of pageViews) {
    const p = e.eventParams || {};
    const path = String(p.page_path || '/').replace(/\/+$/, '') || '/';
    if (!pages.has(path)) pages.set(path, { path, title: p.page_title || null, views: 0, visitors: new Set(), engagedTotal: 0, engagedCount: 0 });
    const page = pages.get(path);
    page.views += 1;
    page.visitors.add(e.visitorId === ANONYMOUS ? `anon:${p.page_view_id}` : e.visitorId);
    if (engaged.has(p.page_view_id)) { page.engagedTotal += engaged.get(p.page_view_id); page.engagedCount += 1; }
    const src = trafficSource(p);
    if (src.medium !== 'internal') {
      const key = `${src.source} / ${src.medium}`;
      sources.set(key, (sources.get(key) || 0) + 1);
    }
  }

  const actionCounts = {};
  for (const e of events) {
    if (e.eventName === 'page_view' || e.eventName === 'page_engagement') continue;
    actionCounts[e.eventName] = (actionCounts[e.eventName] || 0) + 1;
  }
  const clicked = new Set(events.filter(e => e.eventName === 'configurator_entry_click' && e.visitorId !== ANONYMOUS).map(e => e.visitorId));

  // What the identified website visitors did next.
  const started = new Map(); // visitorId -> earliest configurator start
  const startedBy = { gradcap: new Set(), studywear: new Set() };
  for (const p of progress) {
    if (!identified.has(p.visitorId)) continue;
    startedBy[p.configurator]?.add(p.visitorId);
    if (!started.has(p.visitorId) || ts(p.reachedAt) < ts(started.get(p.visitorId))) started.set(p.visitorId, p.reachedAt);
  }
  const checkedOut = new Set(checkouts.map(c => c.visitorId).filter(id => identified.has(id)));
  const purchased = new Set(purchases.map(o => o.visitorId).filter(id => identified.has(id)));

  // Pages seen on the website before the configurator was opened, per visitor who opened it.
  const before = [...started].map(([id, at]) => pageViews.filter(e => e.visitorId === id && ts(e.createdAt) <= ts(at)).length);
  const avg = list => (list.length ? Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 10) / 10 : 0);
  const totalEngaged = [...engaged.values()];

  return {
    visitors: identified.size,
    anonymousPageViews: anonymousViews.length,
    pageViews: pageViews.length,
    avgEngagedSeconds: totalEngaged.length ? Math.round(totalEngaged.reduce((a, b) => a + b, 0) / totalEngaged.length) : 0,
    funnel: {
      websiteVisitors: identified.size,
      clickedConfigurator: clicked.size,
      startedConfigurator: started.size,
      startedGradcap: startedBy.gradcap.size,
      startedStudywear: startedBy.studywear.size,
      checkout: checkedOut.size,
      purchased: purchased.size,
      websiteOnly: identified.size - started.size,
    },
    avgPagesBeforeConfigurator: avg(before),
    topPages: [...pages.values()]
      .map(({ visitors, engagedTotal, engagedCount, ...p }) => ({ ...p, visitors: visitors.size, avgEngagedSeconds: engagedCount ? Math.round(engagedTotal / engagedCount) : null }))
      .sort((a, b) => b.views - a.views).slice(0, 15),
    sources: [...sources].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([source, visits]) => ({ source, visits })),
    actions: Object.entries(actionCounts).sort((a, b) => b[1] - a[1]).map(([eventName, count]) => ({ eventName, count })),
  };
}

export async function buildWebsiteReport(prisma, dateFilter = {}) {
  const createdAt = Object.keys(dateFilter).length ? { createdAt: dateFilter } : {};
  const events = await prisma.eventOccurrence.findMany({
    where: { eventName: { in: WEBSITE_EVENTS }, sourceApp: 'wordpress', ...createdAt },
    select: { visitorId: true, eventName: true, eventParams: true, createdAt: true },
    take: MAX_ROWS,
  });
  const ids = [...new Set(events.map(e => e.visitorId).filter(id => id !== ANONYMOUS))];
  const [progress, checkouts, purchases] = await Promise.all([
    inChunks(ids, part => prisma.configuratorProgress.findMany({ where: { visitorId: { in: part }, milestone: 'started' }, select: { visitorId: true, configurator: true, reachedAt: true } })),
    inChunks(ids, part => prisma.event.findMany({ where: { visitorId: { in: part }, eventName: { in: ['checkout_started', 'begin_checkout'] }, sourceApp: { in: CONFIGURATOR_APPS } }, select: { visitorId: true } })),
    inChunks(ids, part => prisma.order.findMany({ where: { visitorId: { in: part }, status: 'purchased' }, select: { visitorId: true } })),
  ]);
  return { ...summarizeWebsite({ events, progress, checkouts, purchases }), truncated: events.length >= MAX_ROWS };
}

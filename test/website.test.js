import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSiteActivity, trafficSource } from '../src/lib/siteActivity.js';
import { summarizeWebsite } from '../src/lib/websiteReport.js';
import { buildVisits } from '../src/lib/journeys.js';

const at = minutes => new Date(Date.UTC(2026, 11, 20, 10, 0) + minutes * 60000);
const occ = (eventName, minutes, params = {}, sourceApp = 'wordpress', visitorId = 'v1') => ({
  eventId: `${eventName}-${minutes}-${Math.random()}`, visitorId, eventName, sourceApp, createdAt: at(minutes), eventParams: params,
});

test('website history: pages per visit, time, scroll, actions, and the step into the configurator', () => {
  const occurrences = [
    occ('page_view', 0, { page_view_id: 'p1', page_path: '/', page_title: 'Forside', utm_source: 'facebook', utm_medium: 'paid' }),
    occ('scroll_depth', 1, { page_view_id: 'p1', percent_scrolled: 75 }),
    occ('page_engagement', 2, { page_view_id: 'p1', engaged_seconds: 40, scroll_percent: 80 }),
    occ('page_view', 3, { page_view_id: 'p2', page_path: '/pakker/', page_title: 'Pakker', program: 'stx' }),
    occ('configurator_entry_click', 4, { page_view_id: 'p2', link_text: 'Bestil' }),
    occ('configurator_started', 5, { design_id: 'd1' }, 'gradcap_configurator'),
    occ('page_view', 300, { page_view_id: 'p3', page_path: '/faq/', page_referrer: 'https://www.google.com/' }),
  ];
  const activity = buildSiteActivity(occurrences, buildVisits(occurrences, 2));
  assert.equal(activity.pageViews, 3);
  assert.equal(activity.pagesBeforeConfigurator, 2);
  const [later, first] = activity.visits;
  assert.deepEqual(first.pages.map(p => p.path), ['/', '/pakker/']);
  assert.equal(first.pages[0].engagedSeconds, 40);
  assert.equal(first.pages[0].scrollPercent, 80);
  assert.deepEqual(first.actions.map(a => a.eventName), ['configurator_entry_click'], 'scroll is shown on the page, not as an action');
  assert.equal(first.wentToConfigurator, true);
  assert.deepEqual(first.source, { source: 'facebook', medium: 'paid', campaign: null });
  assert.equal(later.wentToConfigurator, false);
  assert.equal(later.source.medium, 'organic');
});

test('traffic source follows GA conventions', () => {
  assert.deepEqual(trafficSource({ gclid: true }), { source: 'google', medium: 'cpc', campaign: null });
  assert.deepEqual(trafficSource({}), { source: '(direct)', medium: '(none)', campaign: null });
  assert.equal(trafficSource({ page_referrer: 'https://studentlife.dk/' }).medium, 'internal');
  assert.equal(trafficSource({ page_referrer: 'https://l.facebook.com/x' }).medium, 'social');
});

test('website report: pages, sources, actions and the website → configurator → order funnel', () => {
  const events = [
    occ('page_view', 0, { page_view_id: 'a', page_path: '/', page_title: 'Forside', utm_source: 'facebook', utm_medium: 'paid' }, 'wordpress', 'v1'),
    occ('page_engagement', 1, { page_view_id: 'a', engaged_seconds: 30 }, 'wordpress', 'v1'),
    occ('page_view', 2, { page_view_id: 'b', page_path: '/pakker/', page_referrer: 'https://studentlife.dk/' }, 'wordpress', 'v1'),
    occ('configurator_entry_click', 3, { page_view_id: 'b' }, 'wordpress', 'v1'),
    occ('page_view', 0, { page_view_id: 'c', page_path: '/', page_referrer: 'https://www.google.com/' }, 'wordpress', 'v2'),
    occ('page_engagement', 1, { page_view_id: 'c', engaged_seconds: 10 }, 'wordpress', 'v2'),
    occ('page_view', 0, { page_view_id: 'd', page_path: '/faq', anonymous: true }, 'wordpress', 'anonymous'),
  ];
  const report = summarizeWebsite({
    events,
    progress: [{ visitorId: 'v1', configurator: 'gradcap', reachedAt: at(4) }, { visitorId: 'other', configurator: 'gradcap', reachedAt: at(1) }],
    checkouts: [{ visitorId: 'v1' }],
    purchases: [{ visitorId: 'v1' }],
  });
  assert.equal(report.visitors, 2);
  assert.equal(report.anonymousPageViews, 1);
  assert.equal(report.pageViews, 4);
  assert.deepEqual(report.funnel, { websiteVisitors: 2, clickedConfigurator: 1, startedConfigurator: 1, startedGradcap: 1, startedStudywear: 0, checkout: 1, purchased: 1, websiteOnly: 1 });
  assert.equal(report.avgPagesBeforeConfigurator, 2);
  const home = report.topPages.find(p => p.path === '/');
  assert.deepEqual({ views: home.views, visitors: home.visitors, avg: home.avgEngagedSeconds }, { views: 2, visitors: 2, avg: 20 });
  assert.deepEqual(report.sources.map(s => s.source).sort(), ['(direct) / (none)', 'facebook / paid', 'google / organic'], 'internal clicks are not a source');
  assert.deepEqual(report.actions, [{ eventName: 'configurator_entry_click', count: 1 }]);
});

test('event snapshot: a parallel insert of the same visitor and event becomes an update, not a 500', async () => {
  const { saveEventSnapshot } = await import('../src/lib/eventSnapshot.js');
  const calls = [];
  const db = { event: {
    upsert: async () => { calls.push('upsert'); throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }); },
    update: async ({ where, data }) => { calls.push(['update', where.visitorId_eventName.eventName, data.eventParams.percent_scrolled]); },
  } };
  await saveEventSnapshot(db, 'v1', 'scroll_depth', { sourceApp: 'wordpress', eventParams: { percent_scrolled: 50 } });
  assert.deepEqual(calls, ['upsert', ['update', 'scroll_depth', 50]]);
  db.event.upsert = async () => { throw Object.assign(new Error('db down'), { code: 'P1001' }); };
  await assert.rejects(saveEventSnapshot(db, 'v1', 'x', {}), /db down/, 'other errors still surface');
});

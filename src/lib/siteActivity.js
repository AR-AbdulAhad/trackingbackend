// studentlife.dk (WordPress) activity of one visitor, for the visitor detail panel: the pages seen
// in each visit, how long and how far down, where the visit came from, what was clicked, and
// whether (and when) the visitor went on to the configurator.

const ts = value => new Date(value || 0).getTime();
const str = (value, max = 500) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);
const num = value => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Number(value) : null);

export const WEBSITE_APP = 'wordpress';
export const CONFIGURATOR_APPS = ['gradcap_configurator', 'studywear_configurator'];
// studentlife.dk events shown as actions (page views and page-leave reports are shown as pages).
export const WEBSITE_ACTIONS = new Set(['configurator_entry_click', 'package_popup_opened', 'program_selected',
  'contact_click', 'outbound_click', 'form_submit', 'file_download', 'scroll_depth']);

// Where a visit came from, in the same terms as GA's source / medium.
export function trafficSource(params = {}) {
  const utmSource = str(params.utm_source, 100);
  const utmMedium = str(params.utm_medium, 100);
  if (utmSource || utmMedium) return { source: utmSource || '(not set)', medium: utmMedium || '(not set)', campaign: str(params.utm_campaign, 100) };
  if (params.gclid) return { source: 'google', medium: 'cpc', campaign: null };
  if (params.fbclid) return { source: 'facebook', medium: 'paid_social', campaign: null };
  const referrer = str(params.page_referrer, 1000);
  if (!referrer) return { source: '(direct)', medium: '(none)', campaign: null };
  let host = '';
  try { host = new URL(referrer).hostname.replace(/^www\./, ''); } catch { return { source: '(direct)', medium: '(none)', campaign: null }; }
  if (host.endsWith('studentlife.dk')) return { source: host, medium: 'internal', campaign: null };
  if (/(^|\.)google\./.test(host) || /bing\.com$|duckduckgo\.com$|yahoo\./.test(host)) return { source: host.split('.')[0] === 'google' ? 'google' : host, medium: 'organic', campaign: null };
  if (/facebook\.com$|instagram\.com$|tiktok\.com$|snapchat\.com$|linkedin\.com$|t\.co$/.test(host)) return { source: host, medium: 'social', campaign: null };
  return { source: host, medium: 'referral', campaign: null };
}

export function buildSiteActivity(occurrences = [], visits = []) {
  const sorted = [...occurrences].sort((a, b) => ts(a.createdAt) - ts(b.createdAt));
  const firstConfigurator = sorted.find(o => CONFIGURATOR_APPS.includes(o.sourceApp));
  const views = new Map();
  const actions = [];
  for (const occ of sorted) {
    if (occ.sourceApp !== WEBSITE_APP) continue;
    const p = occ.eventParams && typeof occ.eventParams === 'object' ? occ.eventParams : {};
    if (occ.eventName === 'page_view') {
      views.set(p.page_view_id || occ.eventId, {
        id: p.page_view_id || occ.eventId,
        at: occ.createdAt,
        path: str(p.page_path, 500) || '/',
        title: str(p.page_title, 200),
        engagedSeconds: null,
        scrollPercent: null,
        program: str(p.program, 40),
        params: p,
      });
    } else if (occ.eventName === 'page_engagement' && views.has(p.page_view_id)) {
      const view = views.get(p.page_view_id);
      view.engagedSeconds = Math.max(view.engagedSeconds || 0, num(p.engaged_seconds) || 0);
      view.scrollPercent = Math.max(view.scrollPercent || 0, num(p.scroll_percent) || 0);
    } else if (WEBSITE_ACTIONS.has(occ.eventName)) {
      if (occ.eventName === 'scroll_depth') {
        const view = views.get(p.page_view_id);
        if (view) view.scrollPercent = Math.max(view.scrollPercent || 0, num(p.percent_scrolled) || 0);
        continue;
      }
      actions.push({ id: occ.eventId, eventName: occ.eventName, at: occ.createdAt,
        label: str(p.link_text || p.program || p.contact_type || p.form_id || p.link_domain || p.configurator, 120) });
    }
  }

  const pages = [...views.values()];
  const visitFor = (time) => {
    let match = null;
    for (const v of visits) if (ts(v.startedAt) <= ts(time) + 1000) match = v;
    return match;
  };
  const byVisit = new Map();
  const ensure = (visit, at) => {
    const key = visit?.visitNumber ?? 0;
    if (!byVisit.has(key)) byVisit.set(key, { visitNumber: visit?.visitNumber ?? null, startedAt: visit?.startedAt ?? at, pages: [], actions: [] });
    return byVisit.get(key);
  };
  for (const page of pages) ensure(visitFor(page.at), page.at).pages.push(page);
  for (const action of actions) ensure(visitFor(action.at), action.at).actions.push(action);

  const visitsOut = [...byVisit.values()].map((v) => {
    const entry = v.pages[0];
    const lastAt = Math.max(...[...v.pages, ...v.actions].map(x => ts(x.at)));
    return {
      visitNumber: v.visitNumber,
      startedAt: v.startedAt,
      entryPage: entry?.path || null,
      exitPage: v.pages[v.pages.length - 1]?.path || null,
      source: trafficSource(entry?.params || {}),
      engagedSeconds: v.pages.reduce((sum, p) => sum + (p.engagedSeconds || 0), 0),
      // The configurator was opened during or right after this website visit.
      wentToConfigurator: Boolean(firstConfigurator && ts(firstConfigurator.createdAt) >= ts(v.startedAt) && ts(firstConfigurator.createdAt) - lastAt < 30 * 60 * 1000),
      pages: v.pages.map(({ params, ...page }) => page),
      actions: v.actions,
    };
  }).sort((a, b) => ts(b.startedAt) - ts(a.startedAt));

  return {
    pageViews: pages.length,
    visits: visitsOut,
    firstConfiguratorAt: firstConfigurator?.createdAt || null,
    // Website activity before the visitor first opened the configurator.
    pagesBeforeConfigurator: firstConfigurator ? pages.filter(p => ts(p.at) <= ts(firstConfigurator.createdAt)).length : pages.length,
  };
}

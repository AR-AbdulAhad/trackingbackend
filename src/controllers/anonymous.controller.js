// Cookieless, anonymous events from visitors who denied analytics cookies (or before they chose).
// What is kept: which page, where the visit came from, time on page, scroll, clicks and configurator
// steps within ONE page load (linked only by a random in-memory page_view_id).
// What is NOT kept: no visitor id, no cookie or GA/Meta id, no IP address, no user agent, no personal
// data, and nothing that could link two page loads to the same person. Nothing is forwarded to GA or Meta.
import crypto from 'crypto';
import { prisma } from '../lib/prisma.js';

// Stored as the visitorId of anonymous events; never a real visitor (no Visitor row).
export const ANONYMOUS_VISITOR = 'anonymous';
const SOURCE_APPS = new Set(['wordpress', 'gradcap_configurator', 'studywear_configurator']);

// Only these, short and non-personal. School is left out: with education and date it can single a student out.
const ALLOWED = {
  page_view_id: 'uuid', page_host: 120, page_path: 300, page_title: 200, page_type: 60, page_referrer: 300,
  utm_source: 100, utm_medium: 100, utm_campaign: 100, utm_term: 100, utm_content: 100, gclid: 'bool', fbclid: 'bool',
  program: 40, package: 40, cap_package: 40, education_type: 40, market: 10, configurator: 60,
  step_name: 60, step_index: 'num', total_steps: 'num', percentage: 'num', milestone: 'num', total_time_spent: 'num',
  engaged_seconds: 'num', scroll_percent: 'num', percent_scrolled: 'num',
  link_url: 300, link_domain: 120, link_text: 100, contact_type: 20, form_id: 80,
  value: 'num', currency: 10, language: 10, viewport: 20, device: 20,
};

// Referrers and links keep origin + path only: query strings can carry e-mails or tokens.
const stripQuery = (value) => {
  try { const u = new URL(value); return `${u.origin}${u.pathname}`; } catch { return null; }
};

export function sanitizeAnonymousParams(params = {}) {
  const out = {};
  for (const [key, rule] of Object.entries(ALLOWED)) {
    const value = params?.[key];
    if (value === undefined || value === null || value === '') continue;
    if (rule === 'num') { const n = Number(value); if (Number.isFinite(n)) out[key] = Math.round(n * 100) / 100; continue; }
    if (rule === 'bool') { out[key] = value === true || value === 'true'; continue; }
    if (rule === 'uuid') { if (/^[0-9a-f-]{36}$/i.test(String(value))) out[key] = String(value); continue; }
    if (typeof value !== 'string') continue;
    let text = value.trim();
    if (key === 'page_referrer' || key === 'link_url') text = stripQuery(text) || '';
    if (/@|\+?\d[\d\s-]{7,}\d/.test(text)) continue; // looks like an e-mail or phone number
    if (text) out[key] = text.slice(0, rule);
  }
  return out;
}

export async function processAnonymousEvent(body = {}) {
  const { eventName, sourceApp, eventParams } = body || {};
  if (typeof eventName !== 'string' || !/^[a-z][a-z0-9_]{1,39}$/.test(eventName)) throw new Error('valid eventName required');
  if (!SOURCE_APPS.has(sourceApp)) throw new Error('valid sourceApp required');
  if (['purchase', 'purchase_completed'].includes(eventName)) throw new Error('purchases are never anonymous');
  const params = sanitizeAnonymousParams(eventParams);
  if (!params.page_view_id) throw new Error('page_view_id required');
  const stored = { ...params, anonymous: true };
  await prisma.eventOccurrence.create({ data: {
    eventId: crypto.randomUUID(), visitorId: ANONYMOUS_VISITOR, eventName, sourceApp, designId: null,
    eventParams: stored, processed: true,
  } });
  return { success: true };
}

export const trackAnonymousEvent = async (req, res) => {
  try {
    let body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch { return res.status(400).json({ error: 'Invalid JSON body' }); }
    }
    res.status(200).json(await processAnonymousEvent(body));
  } catch (error) {
    if (/required|never/.test(error.message || '')) return res.status(400).json({ error: error.message });
    console.error('Error in /anonymous:', error.message);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

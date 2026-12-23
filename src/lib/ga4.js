// GA4 Measurement Protocol: the backend's own, direct connection to Google Analytics.
// Uses the visitor's real GA client id (from the _ga cookie) when known, so server-sent events
// join the same GA user and session as the browser's events.

// Never sent to Google: personal data and our internal bookkeeping.
const BLOCKED_PARAMS = new Set([
  'email', 'customeremail', 'phone', 'customerphone', 'fullphone', 'name', 'customername',
  'firstname', 'lastname', 'address', 'street', 'zip', 'postcode', 'city_name',
  'tracked_by', 'ga_client_id', 'ga_session_id', 'visitorid', 'visitor_id',
]);

// GA4 limits: 25 params, names up to 40 chars, string values up to 100 chars.
export function sanitizeGaParams(params = {}) {
  const out = {};
  for (const [key, value] of Object.entries(params || {})) {
    if (Object.keys(out).length >= 25) break;
    if (BLOCKED_PARAMS.has(key.toLowerCase())) continue;
    const name = key.replace(/[^a-zA-Z0-9_]/g, '_').replace(/^[^a-zA-Z]+/, '').slice(0, 40);
    if (!name || /^(google_|ga_|firebase_)/i.test(name)) continue;
    if (typeof value === 'number' && Number.isFinite(value)) out[name] = value;
    else if (typeof value === 'boolean') out[name] = value ? 1 : 0;
    else if (typeof value === 'string' && value.trim()) out[name] = value.slice(0, name === 'page_location' ? 1000 : name === 'page_referrer' ? 420 : 100);
    else if (Array.isArray(value) && value.length && value.every(v => typeof v === 'string')) out[name] = value.join(',').slice(0, 100);
  }
  return out;
}

export function buildGa4Payload(eventName, clientId, eventParams = {}, { sessionId, items } = {}) {
  const params = sanitizeGaParams(eventParams);
  if (sessionId) params.session_id = String(sessionId);
  // Without engagement time GA does not count the event as an active user/session.
  params.engagement_time_msec ??= Math.max(1, Math.round(Number(eventParams.engaged_seconds) * 1000) || 1);
  if (Array.isArray(items) && items.length) params.items = items.slice(0, 200);
  return { client_id: String(clientId), events: [{ name: String(eventName).slice(0, 40), params }] };
}

// Returns { ok, status } so the caller can record whether GA accepted the request.
export const sendGA4Event = async (eventName, clientId, eventParams, options = {}) => {
  const measurementId = process.env.GA4_MEASUREMENT_ID;
  const apiSecret = process.env.GA4_API_SECRET;
  if (!measurementId || !apiSecret) {
    console.warn('GA4 MP not configured. Skipping event:', eventName);
    return { ok: false, status: 'not_configured' };
  }
  const payload = buildGa4Payload(eventName, clientId, eventParams, options);
  try {
    // GA4_MP_DEBUG=true (tests, staging): Google validates the hit but does not record it.
    if (process.env.GA4_MP_DEBUG === 'true') options = { ...options, debug: true };
    const debug = options.debug ? '/debug' : '';
    const url = `https://www.google-analytics.com${debug}/mp/collect?measurement_id=${encodeURIComponent(measurementId)}&api_secret=${encodeURIComponent(apiSecret)}`;
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    if (options.debug) return { ok: response.ok, status: response.ok ? 'validated' : 'failed', validation: await response.json().catch(() => null) };
    if (!response.ok) {
      console.error('GA4 MP Error:', response.status, await response.text());
      return { ok: false, status: 'failed' };
    }
    return { ok: true, status: 'sent' };
  } catch (error) {
    console.error('Failed to send GA4 event:', error.message);
    return { ok: false, status: 'failed' };
  }
};

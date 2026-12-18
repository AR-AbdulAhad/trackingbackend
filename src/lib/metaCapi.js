import crypto from 'crypto';

// Keep in sync with META_EVENTS in Cap/caplivefrontend/src/lib/trackingContract.js:
// the browser Pixel and this server send the same name + event_id so Meta deduplicates them.
export const META_EVENTS = {
  view_item: 'ViewContent',
  configurator_started: 'CustomizeProduct',
  package_selected: 'PackageSelected',
  configurator_completed: 'ConfiguratorCompleted',
  add_to_cart: 'AddToCart',
  begin_checkout: 'InitiateCheckout',
  checkout_started: 'InitiateCheckout',
  purchase: 'Purchase',
  purchase_completed: 'Purchase',
};
export const isMetaEvent = eventName => Boolean(META_EVENTS[eventName]);

const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const hashText = value => (typeof value === 'string' && value.trim() ? sha(value.trim().toLowerCase()) : null);
// Meta wants digits only, including the country code. Danish 8-digit numbers get 45.
export function normalizePhone(raw) {
  const digits = String(raw || '').replace(/[^0-9]/g, '').replace(/^00/, '');
  if (!digits) return null;
  return digits.length === 8 ? `45${digits}` : digits;
}
const COUNTRY = { denmark: 'dk', danmark: 'dk', greenland: 'gl', 'grønland': 'gl', groenland: 'gl' };

export function buildMetaEvent({ eventName, eventId, visitorId, params = {}, visitor = {}, interest = {}, clientIp, userAgent, eventSourceUrl, fbp, fbc, now = Date.now() }) {
  const metaName = META_EVENTS[eventName];
  if (!metaName) return null;
  const email = params.email || params.customerEmail || visitor.email;
  const phone = normalizePhone(params.phone || params.fullPhone || params.customerPhone || visitor.phone);
  const [firstName, ...rest] = String(visitor.name || '').trim().split(/\s+/);
  const country = String(params.country || '').trim().toLowerCase();
  const userData = {
    external_id: [sha(String(visitorId).trim().toLowerCase())],
    ...(email ? { em: [hashText(email)] } : {}),
    ...(phone ? { ph: [sha(phone)] } : {}),
    ...((params.firstName || firstName) ? { fn: [hashText(params.firstName || firstName)] } : {}),
    ...((params.lastName || rest.length) ? { ln: [hashText(params.lastName || rest.join(' '))] } : {}),
    ...(params.city ? { ct: [hashText(String(params.city).replace(/\s/g, ''))] } : {}),
    ...(params.postalCode ? { zp: [hashText(String(params.postalCode))] } : {}),
    ...(country ? { country: [hashText(COUNTRY[country] || country)] } : {}),
    ...((clientIp || visitor.lastIp) ? { client_ip_address: String(clientIp || visitor.lastIp).split(',')[0].trim() } : {}),
    ...((userAgent || visitor.lastUserAgent) ? { client_user_agent: userAgent || visitor.lastUserAgent } : {}),
    ...((fbp || visitor.fbp) ? { fbp: fbp || visitor.fbp } : {}),
    ...((fbc || visitor.fbc) ? { fbc: fbc || visitor.fbc } : {}),
  };

  const education = params.education_type || visitor.educationType || interest.top_education;
  const pkg = params.cap_package || interest.top_package;
  const value = Number(params.value);
  const customData = {
    content_type: 'product',
    content_ids: [pkg ? `student_cap_${pkg}` : 'student_cap'],
    content_name: 'Studenterhue',
    ...(education ? { content_category: education, education_type: education } : {}),
    ...(pkg ? { cap_package: pkg } : {}),
    ...(Number.isFinite(value) && params.value !== undefined && params.value !== null ? { value, currency: params.currency || 'DKK' } : {}),
    ...(params.transaction_id ? { order_id: String(params.transaction_id) } : {}),
    ...(visitor.graduationYear ? { graduation_year: visitor.graduationYear } : {}),
    ...(visitor.school ? { school: visitor.school } : {}),
    ...(interest.intent_level ? { intent_level: interest.intent_level } : {}),
    ...(interest.product_interest ? { product_interest: interest.product_interest } : {}),
    ...(interest.top_combo_views ? { repeat_views: interest.top_combo_views } : {}),
  };

  return {
    event_name: metaName,
    event_time: Math.floor(now / 1000),
    ...(eventId ? { event_id: String(eventId) } : {}),
    action_source: 'website',
    ...(eventSourceUrl ? { event_source_url: eventSourceUrl } : {}),
    user_data: userData,
    custom_data: customData,
  };
}

export async function sendMetaEvent(input, fetcher = fetch) {
  const pixelId = process.env.META_PIXEL_ID;
  const token = process.env.META_ACCESS_TOKEN;
  if (!pixelId || !token) {
    console.warn('Meta CAPI not configured. Skipping event:', input.eventName);
    return false;
  }
  const event = buildMetaEvent(input);
  if (!event) return false;
  const version = process.env.META_API_VERSION || 'v21.0';
  const body = { data: [event], ...(process.env.META_TEST_EVENT_CODE ? { test_event_code: process.env.META_TEST_EVENT_CODE } : {}) };
  try {
    const response = await fetcher(`https://graph.facebook.com/${version}/${pixelId}/events?access_token=${encodeURIComponent(token)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) console.error('Meta CAPI Error:', await response.text());
    return response.ok;
  } catch (error) {
    console.error('Failed to send Meta CAPI event:', error.message);
    return false;
  }
}

// _fbp cookie: fb.<subdomain>.<creation ms>.<random>, newer Pixel versions append a short suffix.
export const isValidFbp = value => typeof value === 'string' && /^fb\.\d\.\d+\.\d+(\.[A-Za-z0-9_-]{1,32})?$/.test(value);

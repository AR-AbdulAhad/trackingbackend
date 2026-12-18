import { test } from 'node:test';
import assert from 'node:assert/strict';
import { updateInterestProfile, summarizeInterest, audienceNamesFor } from '../src/lib/interestProfile.js';
import { buildMetaEvent, normalizePhone, sendMetaEvent, isValidFbp } from '../src/lib/metaCapi.js';

const view = (profile, extra = {}) => updateInterestProfile(profile, { eventName: 'view_item', sourceApp: 'gradcap_configurator', educationType: 'STX', packageType: 'premium', ...extra });

test('repeat Premium STX viewer is high intent and gets a repeat-viewer audience', () => {
  let profile = null;
  for (let i = 0; i < 3; i++) profile = view(profile);
  assert.equal(profile.combo['STX:premium'], 3);
  const summary = summarizeInterest(profile);
  assert.equal(summary.intent_level, 'high');
  assert.equal(summary.top_education, 'STX');
  assert.equal(summary.top_package, 'premium');
  assert.equal(summary.product_interest, 'graduation_cap');
  assert.ok(audienceNamesFor({ interestProfile: profile }).includes('repeat_viewer_stx_premium'));
});

test('studywear-only visitor is separated from cap shoppers', () => {
  const profile = updateInterestProfile(null, { eventName: 'view_item', sourceApp: 'studywear_configurator' });
  const summary = summarizeInterest(profile);
  assert.equal(summary.product_interest, 'studywear');
  assert.ok(audienceNamesFor({ interestProfile: profile }).includes('studywear_only'));
  const both = view(profile);
  assert.equal(summarizeInterest(both).product_interest, 'both');
});

test('funnel only moves forward and purchase makes a customer', () => {
  let profile = updateInterestProfile(null, { eventName: 'checkout_started', sourceApp: 'gradcap_configurator' });
  assert.equal(summarizeInterest(profile).intent_level, 'hot');
  profile = view(profile);
  assert.equal(profile.funnel, 'checkout');
  profile = updateInterestProfile(profile, { eventName: 'purchase', sourceApp: 'gradcap_configurator' });
  assert.equal(summarizeInterest(profile).intent_level, 'customer');
  assert.ok(!audienceNamesFor({ interestProfile: profile }).some(name => name.startsWith('abandoned_')));
});

test('luksus is reported as luxury and step progress is capped', () => {
  let profile = view(null, { packageType: 'luksus' });
  assert.equal(profile.package.luxury, 1);
  profile = updateInterestProfile(profile, { eventName: 'configurator_step_view', sourceApp: 'gradcap_configurator', percentage: 140 });
  assert.equal(profile.max_progress, 100);
  assert.equal(summarizeInterest(profile).intent_level, 'high');
});

test('Meta event carries event_id, hashed identity and interest data', () => {
  const event = buildMetaEvent({
    eventName: 'add_to_cart', eventId: 'evt-1', visitorId: 'visitor-1',
    params: { value: 1299, currency: 'DKK', education_type: 'STX', cap_package: 'premium' },
    visitor: { email: ' Test@Example.com ', phone: '12 34 56 78', name: 'Anna Hansen', school: 'Aarhus Katedralskole', graduationYear: 2027, fbp: 'fb.1.1.2', lastUserAgent: 'UA' },
    interest: { intent_level: 'high', product_interest: 'graduation_cap', top_combo_views: 3 },
    clientIp: '1.2.3.4, 10.0.0.1', eventSourceUrl: 'https://studentlife.dk/studentlife/',
  });
  assert.equal(event.event_name, 'AddToCart');
  assert.equal(event.event_id, 'evt-1');
  assert.equal(event.user_data.client_ip_address, '1.2.3.4');
  assert.equal(event.user_data.client_user_agent, 'UA');
  assert.equal(event.user_data.fbp, 'fb.1.1.2');
  assert.match(event.user_data.em[0], /^[0-9a-f]{64}$/);
  assert.notEqual(event.user_data.em[0], 'test@example.com');
  assert.deepEqual(event.custom_data.content_ids, ['student_cap_premium']);
  assert.equal(event.custom_data.education_type, 'STX');
  assert.equal(event.custom_data.intent_level, 'high');
  assert.equal(event.custom_data.graduation_year, 2027);
  assert.equal(event.custom_data.value, 1299);
  assert.equal(JSON.stringify(event).includes('Test@Example.com'), false);
  assert.equal(buildMetaEvent({ eventName: 'configurator_option_selected', visitorId: 'v' }), null);
});

test('Danish phone numbers get the country code', () => {
  assert.equal(normalizePhone('12 34 56 78'), '4512345678');
  assert.equal(normalizePhone('+45 12345678'), '4512345678');
  assert.equal(normalizePhone('0045 12345678'), '4512345678');
  assert.equal(normalizePhone(''), null);
});

test('sendMetaEvent posts to the Graph API when configured', async () => {
  const saved = { ...process.env };
  Object.assign(process.env, { META_PIXEL_ID: '123', META_ACCESS_TOKEN: 'tok', META_TEST_EVENT_CODE: 'TEST1' });
  const calls = [];
  const ok = await sendMetaEvent({ eventName: 'purchase', eventId: 'purchase:A1', visitorId: 'v', params: { value: 10, currency: 'DKK', transaction_id: 'A1' } },
    async (url, options) => { calls.push({ url, body: JSON.parse(options.body) }); return { ok: true }; });
  process.env = saved;
  assert.equal(ok, true);
  assert.match(calls[0].url, /graph\.facebook\.com\/v\d+\.\d+\/123\/events/);
  assert.equal(calls[0].body.test_event_code, 'TEST1');
  assert.equal(calls[0].body.data[0].event_id, 'purchase:A1');
  assert.equal(calls[0].body.data[0].event_name, 'Purchase');
});

test('fbp check accepts old and new Pixel cookie formats only', () => {
  assert.equal(isValidFbp('fb.1.1797264605147.1521573405'), true);
  assert.equal(isValidFbp('fb.1.1797264605147.1521573405.AQECAQIB'), true);
  assert.equal(isValidFbp('fb.1.1.1.<script>'), false);
  assert.equal(isValidFbp(undefined), false);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeAnonymousParams, processAnonymousEvent } from '../src/controllers/anonymous.controller.js';

const PV = '6f1c2b8e-1111-4c2d-9e3f-000000000001';

test('anonymous events keep page facts and drop anything personal or identifying', () => {
  const out = sanitizeAnonymousParams({
    page_view_id: PV, page_path: '/pakker/', page_title: 'Pakker',
    page_referrer: 'https://l.facebook.com/l.php?u=x&email=a@b.dk', link_url: 'https://instagram.com/x?token=abc',
    program: 'stx', school: 'Aarhus Katedralskole', email: 'a@b.dk', phone: '12345678', visitorId: 'x', ga_client_id: '1.2',
    link_text: 'mail me a@b.dk', engaged_seconds: '42.4', gclid: true, nested: { a: 1 },
  });
  assert.deepEqual(Object.keys(out).sort(), ['engaged_seconds', 'gclid', 'link_url', 'page_path', 'page_referrer', 'page_title', 'page_view_id', 'program'].sort());
  assert.equal(out.page_referrer, 'https://l.facebook.com/l.php');
  assert.equal(out.link_url, 'https://instagram.com/x');
  assert.equal(out.engaged_seconds, 42.4);
  assert.equal(sanitizeAnonymousParams({ page_view_id: 'not-a-uuid' }).page_view_id, undefined);
});

test('anonymous endpoint refuses purchases, unknown apps and events without a page load id', async () => {
  await assert.rejects(processAnonymousEvent({ eventName: 'purchase', sourceApp: 'wordpress', eventParams: { page_view_id: PV } }), /never anonymous/);
  await assert.rejects(processAnonymousEvent({ eventName: 'page_view', sourceApp: 'evil', eventParams: { page_view_id: PV } }), /sourceApp/);
  await assert.rejects(processAnonymousEvent({ eventName: 'page_view', sourceApp: 'wordpress', eventParams: {} }), /page_view_id/);
  await assert.rejects(processAnonymousEvent({ eventName: 'Bad Name', sourceApp: 'wordpress', eventParams: { page_view_id: PV } }), /eventName/);
});


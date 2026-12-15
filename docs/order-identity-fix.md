# Order identity and duplicate protection

The visitor screenshot showed two purchased rows with the same payment reference and a doubled total (656 DKK x 2). The legacy writers used find-first followed by create, which can race when HTTP and socket deliveries arrive together. A separate order-data endpoint also invented a new timestamp reference when no reference was provided.

Changes:

- All order writers now share `saveTrackedOrder`, using a database-unique transaction key independent of visitor identity. Repeated confirmed deliveries update the existing order. Missing purchase identities are rejected; cart events without an identity remain events, not orders. Late cart updates cannot downgrade a paid order.
- Server order-data routes now require the same `PAYMENT_TRACKING_TOKEN` as the confirmed-purchase endpoint. Update any legacy server integration to send `Authorization: Bearer ...`; never put this secret in frontend code.
- Source order ID (`sourceOrderId`) and source order number (`sourceOrderNumber`) are separate from payment reference and tracking database row ID. The cap backend sends its actual `Order.id` and `Order.orderNumber` to the authenticated tracker.
- Visitor history, visitor totals, executive revenue/conversions and funnel purchase counts deduplicate known transaction identities on read. Historical records are retained, not deleted. Different unknown orders are not merged just because their prices/timestamps match.
- Dashboard cards display `Order #<sourceOrderId>`. If the historical mapping is missing they say `Order ID awaiting sync`, rather than pretending a payment UUID or tracker row ID is the actual order ID.

Deployment:

1. Apply `db/20261215_tracking_audit.sql` if not already applied, then `db/20261215_order_source_identity.sql` to the tracking database. Regenerate its Prisma client.
2. Deploy trackingbackend, caplivebackend and trackingdashboard together; keep the shared server token configured.
3. For purchases already in the new cap analytics ledger, run `node scripts/backfill-order-identities.cjs` in caplivebackend for a dry run. Review matched/unresolved counts; run with `--apply` to populate exact source IDs and queue internal re-sync. Existing GA `sentAt` stays intact, so purchases are not resent to GA.
4. Older UUID-only records, predating the ledger, require a payment/order export linking that exact reference to the real order ID. The screenshot alone cannot supply this mapping. No production data was deleted or backfilled in this session.

Tests cover the screenshot's 656-DKK duplicate, distinct equal-value purchases, source-ID enrichment, missing references, concurrent delivery through one unique key and late cart updates. Concurrency tests use a deterministic database mock; live MySQL/deployment verification remains required.

Existing executive totals assume a single reporting currency; cross-currency conversion is outside this fix.

-- Apply after 20261215_tracking_audit.sql, before deploying the order-identity fix.
-- Actual order IDs come from the payment backend, never from the tracking table ID.
ALTER TABLE `Order`
  ADD COLUMN `sourceOrderId` VARCHAR(191) NULL,
  ADD COLUMN `sourceOrderNumber` VARCHAR(191) NULL;
-- Existing duplicate rows are preserved as evidence. API/read models deduplicate by
-- known order identity. Do not delete or guess mappings from UUID payment references.

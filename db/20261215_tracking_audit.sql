-- Apply before deploying the updated tracker; no existing event snapshots are removed.
ALTER TABLE `Visitor` MODIFY `educationType` ENUM('GUX','STX','HHX','HTX','HF','EUX','EUD','SOSUASSISTENT','SOSUHJAELPER','FRISOER','KOSMETOLOG','PAEDAGOG','PAU','ERNAERINGSASSISTENT','STU','LANDMAND') NULL;
CREATE TABLE `EventOccurrence` (
  `eventId` VARCHAR(100) NOT NULL,
  `visitorId` VARCHAR(36) NOT NULL,
  `eventName` VARCHAR(100) NOT NULL,
  `sourceApp` VARCHAR(50) NOT NULL,
  `designId` VARCHAR(36) NULL,
  `eventParams` JSON NOT NULL,
  `processed` BOOLEAN NOT NULL DEFAULT false,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`eventId`),
  INDEX `EventOccurrence_designId_createdAt_idx` (`designId`, `createdAt`),
  INDEX `EventOccurrence_eventName_createdAt_idx` (`eventName`, `createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
ALTER TABLE `Order` ADD COLUMN `transactionId` VARCHAR(191) NULL;
CREATE UNIQUE INDEX `Order_transactionId_key` ON `Order` (`transactionId`);

-- Admin two-factor authentication. Additive only; apply before deploying the updated backend.
ALTER TABLE `AdminUser`
  ADD COLUMN `twoFactorEnabled` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `backupCodes` LONGTEXT NULL;

CREATE TABLE `AdminAuthenticator` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `adminId` BIGINT NOT NULL,
  `name` VARCHAR(191) NOT NULL,
  `secretEnc` TEXT NOT NULL,
  `verified` BOOLEAN NOT NULL DEFAULT false,
  `lastUsedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `AdminAuthenticator_adminId_idx` (`adminId`),
  CONSTRAINT `AdminAuthenticator_adminId_fkey` FOREIGN KEY (`adminId`) REFERENCES `AdminUser` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

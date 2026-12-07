-- AlterTable
ALTER TABLE "User" ADD COLUMN     "deletionCodeAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "deletionCodeExpiresAt" TIMESTAMP(3),
ADD COLUMN     "deletionCodeHash" TEXT,
ADD COLUMN     "deletionScheduledAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "User_deletionScheduledAt_idx" ON "User"("deletionScheduledAt");

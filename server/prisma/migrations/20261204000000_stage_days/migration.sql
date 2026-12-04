-- Staged restrictions by days late (terms v1.5): SMS, then outgoing calls,
-- then social and video apps, then a full lock. Shops asked for all of it
-- within the first month instead of one step per missed installment.
ALTER TABLE "device_policies" ADD COLUMN "stage_sms_days" INTEGER NOT NULL DEFAULT 3;
ALTER TABLE "device_policies" ADD COLUMN "stage_calls_days" INTEGER NOT NULL DEFAULT 7;
ALTER TABLE "device_policies" ADD COLUMN "stage_apps_days" INTEGER NOT NULL DEFAULT 15;
ALTER TABLE "device_policies" ADD COLUMN "stage_lock_days" INTEGER NOT NULL DEFAULT 20;

-- One phone's own day counts, set after the sale. Null: the phone follows the
-- shop's. Never applied below what the customer signed.
ALTER TABLE "devices" ADD COLUMN "stage_sms_days" INTEGER;
ALTER TABLE "devices" ADD COLUMN "stage_calls_days" INTEGER;
ALTER TABLE "devices" ADD COLUMN "stage_apps_days" INTEGER;
ALTER TABLE "devices" ADD COLUMN "stage_lock_days" INTEGER;

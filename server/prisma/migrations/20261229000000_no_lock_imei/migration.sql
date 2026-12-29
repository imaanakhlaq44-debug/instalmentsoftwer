-- A sale without a lock must not hold a phone's IMEI against every other shop.
--
-- Such a sale costs nothing to make, so one shop could register any IMEI that
-- way and keep the shop that really has the phone from selling it. Across
-- shops an IMEI is now unique among live registrations WITH a lock; within one
-- shop it stays unique among all live registrations.
--
-- Both rules are weaker than the one they replace, so no existing row can
-- break them.
CREATE UNIQUE INDEX "devices_dealer_imei_active_key" ON "devices"("dealer_id", "imei") WHERE ("retired_at" IS NULL);

DROP INDEX "devices_imei_active_key";

CREATE UNIQUE INDEX "devices_imei_active_key" ON "devices"("imei") WHERE (("retired_at" IS NULL) AND ("no_lock" = false));

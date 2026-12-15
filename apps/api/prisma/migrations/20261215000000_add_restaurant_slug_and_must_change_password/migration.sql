-- AlterTable: add slug to restaurants (backfill existing rows cleanly before NOT NULL + UNIQUE)
ALTER TABLE "restaurants" ADD COLUMN "slug" TEXT;

UPDATE "restaurants"
SET "slug" = CASE
  WHEN NULLIF(TRIM(BOTH '-' FROM REGEXP_REPLACE(LOWER("name"), '[^a-z0-9]+', '-', 'g')), '') IS NOT NULL
  THEN TRIM(BOTH '-' FROM REGEXP_REPLACE(LOWER("name"), '[^a-z0-9]+', '-', 'g')) || '-' || LEFT("id", 8)
  ELSE 'hotel-' || LEFT("id", 8)
END
WHERE "slug" IS NULL;

ALTER TABLE "restaurants" ALTER COLUMN "slug" SET NOT NULL;
CREATE UNIQUE INDEX "restaurants_slug_key" ON "restaurants"("slug");

-- AlterTable: add must_change_password flag to users
ALTER TABLE "users" ADD COLUMN "must_change_password" BOOLEAN NOT NULL DEFAULT false;

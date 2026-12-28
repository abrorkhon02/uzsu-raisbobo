-- Additive. The picture somebody chose for the People page: one of the avatars by its key, or an own photo with its
-- thumbnail. No row means initials, and removing a picture deletes the row. A version comes from one sequence for
-- everybody, so that none is used again after a removal.
CREATE TABLE "person_pictures" (
    "telegram_id" BIGINT NOT NULL,
    "avatar" VARCHAR(32),
    "photo" BYTEA,
    "thumb" BYTEA,
    "type" VARCHAR(16),
    "version" SERIAL NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "person_pictures_pkey" PRIMARY KEY ("telegram_id"),
    CONSTRAINT "person_pictures_kind_check" CHECK (
        ("avatar" IS NULL) = ("photo" IS NOT NULL) AND ("photo" IS NOT NULL) = ("thumb" IS NOT NULL) AND ("photo" IS NOT NULL) = ("type" IS NOT NULL)),
    CONSTRAINT "person_pictures_avatar_check" CHECK ("avatar" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    CONSTRAINT "person_pictures_type_check" CHECK ("type" IN ('image/webp', 'image/jpeg')),
    CONSTRAINT "person_pictures_photo_check" CHECK (octet_length("photo") BETWEEN 1 AND 204800),
    CONSTRAINT "person_pictures_thumb_check" CHECK (octet_length("thumb") BETWEEN 1 AND 20480)
);

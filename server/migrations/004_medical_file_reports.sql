ALTER TABLE medical_record_versions ADD COLUMN IF NOT EXISTS metadata_object_key TEXT UNIQUE;

CREATE INDEX IF NOT EXISTS medical_records_category_idx ON medical_records (category, updated_at DESC);

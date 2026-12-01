DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'accounts' AND column_name = 'stellar_address'
  ) THEN
    ALTER TABLE accounts RENAME COLUMN stellar_address TO pi_uid;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'audit_logs' AND column_name = 'actor_address'
  ) THEN
    ALTER TABLE audit_logs RENAME COLUMN actor_address TO actor_uid;
  END IF;
END $$;

DROP TABLE IF EXISTS auth_challenges;
DROP TABLE IF EXISTS indexed_events;

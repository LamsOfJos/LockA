import { LocalKms } from '../services/keys/local-kms.js';
import { AwsKmsKeyProvider } from '../services/keys/aws-kms-key-provider.js';
import { LocalObjectStore } from '../services/vault/local-object-store.js';
import { S3ObjectStore } from '../services/vault/s3-object-store.js';
import { VaultService } from '../services/vault/vault-service.js';
import { createDatabase } from './pool.js';
import { loadConfig } from '../config.js';

const config = loadConfig();

async function migrateVaultObjects(): Promise<void> {
  if (!config.DATABASE_URL) throw new Error('DATABASE_URL is required');
  if (config.VAULT_STORAGE_DRIVER !== 's3' || !config.VAULT_S3_BUCKET) throw new Error('Configure S3 vault storage before migrating objects');
  if (config.VAULT_KEY_PROVIDER !== 'aws-kms' || !config.AWS_KMS_KEY_ID) throw new Error('Configure AWS KMS before migrating objects');
  const legacyKey = config.LEGACY_VAULT_MASTER_KEY ?? config.VAULT_MASTER_KEY;
  if (legacyKey === '0'.repeat(64)) throw new Error('Set LEGACY_VAULT_MASTER_KEY to the key that encrypted the existing local vault');

  const db = createDatabase(config);
  if (!db) throw new Error('DATABASE_URL is required');
  const oldVault = new VaultService(new LocalKms(legacyKey), new LocalObjectStore(config.VAULT_LOCAL_PATH));
  const newVault = new VaultService(
    new AwsKmsKeyProvider(config.AWS_KMS_KEY_ID, config.AWS_KMS_REGION ?? config.VAULT_S3_REGION),
    new S3ObjectStore({
      bucket: config.VAULT_S3_BUCKET,
      region: config.VAULT_S3_REGION,
      prefix: config.VAULT_S3_PREFIX,
      endpoint: config.VAULT_S3_ENDPOINT,
      forcePathStyle: config.VAULT_S3_FORCE_PATH_STYLE,
      accessKeyId: config.VAULT_S3_ACCESS_KEY_ID,
      secretAccessKey: config.VAULT_S3_SECRET_ACCESS_KEY,
    }),
  );

  try {
    const { rows } = await db.query(
      `SELECT v.id, v.object_key AS "objectKey", v.metadata_object_key AS "metadataObjectKey",
         v.record_id AS "recordId", r.patient_account_id AS "patientId"
       FROM medical_record_versions v JOIN medical_records r ON r.id = v.record_id
       ORDER BY v.created_at ASC`,
    );
    let migrated = 0;
    let skipped = 0;
    for (const row of rows) {
      // New S3 object keys are UUIDs. Historical local keys include patient and record path segments.
      if (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(row.objectKey)) {
        skipped += 1;
        continue;
      }
      const original = await oldVault.read(row.objectKey);
      const replacement = await newVault.store({
        passportId: row.patientId,
        recordId: row.recordId,
        contentType: original.contentType,
        bytes: original.bytes,
      });
      let replacementMetadataKey: string | null = null;
      if (row.metadataObjectKey) {
        const metadata = await oldVault.read(row.metadataObjectKey);
        replacementMetadataKey = (await newVault.store({
          passportId: row.patientId,
          recordId: row.recordId,
          contentType: metadata.contentType,
          bytes: metadata.bytes,
        })).objectKey;
      }
      await db.query(
        `UPDATE medical_record_versions SET object_key = $2, metadata_object_key = $3,
          content_hash = $4, content_type = $5, size_bytes = $6, key_id = $7 WHERE id = $1`,
        [row.id, replacement.objectKey, replacementMetadataKey, replacement.contentHash,
          replacement.contentType, replacement.sizeBytes, replacement.keyId],
      );
      migrated += 1;
      console.info(`Migrated encrypted vault object ${migrated}/${rows.length}`);
    }
    console.info(`Vault migration complete: ${migrated} migrated, ${skipped} already on S3.`);
  } finally {
    await db.end();
  }
}

migrateVaultObjects().catch((error: unknown) => {
  console.error('Vault migration failed. Keep the original local vault intact until the migration is verified.');
  console.error(error);
  process.exitCode = 1;
});

import type { AppConfig } from '../config.js';
import type { Database } from '../db/pool.js';
import { StubSummaryService } from './ai/summary-service.js';
import { PostgresAuditService } from './audit/audit-service.js';
import { AwsKmsKeyProvider } from './keys/aws-kms-key-provider.js';
import type { KeyProvider } from './keys/key-provider.js';
import { LocalKms } from './keys/local-kms.js';
import { ConsoleNotificationService } from './notifications/notification-service.js';
import { ClamAvVirusScanner, DisabledVirusScanner, type VirusScanner } from './security/virus-scanner.js';
import { LocalObjectStore } from './vault/local-object-store.js';
import { S3ObjectStore } from './vault/s3-object-store.js';
import { VaultService } from './vault/vault-service.js';
import type { ObjectStore } from './vault/object-store.js';

export interface AppServices {
  keyProvider: KeyProvider;
  virusScanner: VirusScanner;
  vault: VaultService;
  notifications: ConsoleNotificationService;
  audit: PostgresAuditService;
  ai: StubSummaryService;
}

export function buildServices(config: AppConfig, db: Database | null): AppServices {
  const keyProvider = buildKeyProvider(config);
  const objectStore = buildObjectStore(config);
  const virusScanner = config.MALWARE_SCANNER_DRIVER === 'clamav'
    ? new ClamAvVirusScanner(config.CLAMAV_HOST!, config.CLAMAV_PORT, config.CLAMAV_TIMEOUT_MS)
    : new DisabledVirusScanner();

  return {
    keyProvider,
    virusScanner,
    vault: new VaultService(keyProvider, objectStore),
    notifications: new ConsoleNotificationService(),
    audit: new PostgresAuditService(db),
    ai: new StubSummaryService(),
  };
}

function buildKeyProvider(config: AppConfig): KeyProvider {
  if (config.VAULT_KEY_PROVIDER === 'aws-kms') {
    if (!config.AWS_KMS_KEY_ID) throw new Error('AWS_KMS_KEY_ID is required for the AWS KMS vault provider');
    return new AwsKmsKeyProvider(config.AWS_KMS_KEY_ID, config.AWS_KMS_REGION ?? config.VAULT_S3_REGION);
  }
  return new LocalKms(config.VAULT_MASTER_KEY);
}

function buildObjectStore(config: AppConfig): ObjectStore {
  if (config.VAULT_STORAGE_DRIVER === 's3') {
    if (!config.VAULT_S3_BUCKET) throw new Error('VAULT_S3_BUCKET is required for S3 vault storage');
    return new S3ObjectStore({
      bucket: config.VAULT_S3_BUCKET,
      region: config.VAULT_S3_REGION,
      prefix: config.VAULT_S3_PREFIX,
      endpoint: config.VAULT_S3_ENDPOINT,
      forcePathStyle: config.VAULT_S3_FORCE_PATH_STYLE,
      accessKeyId: config.VAULT_S3_ACCESS_KEY_ID,
      secretAccessKey: config.VAULT_S3_SECRET_ACCESS_KEY,
    });
  }
  return new LocalObjectStore(config.VAULT_LOCAL_PATH);
}

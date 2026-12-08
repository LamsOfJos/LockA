import {
  GetSecretValueCommand,
  SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager';

const secretArnPattern = /^arn:[^:]+:secretsmanager:([a-z0-9-]+):\d{12}:secret:.+$/;
const cacheDurationMs = 60_000;

interface CachedPassword {
  value: string;
  expiresAt: number;
}

const clients = new Map<string, SecretsManagerClient>();
const passwords = new Map<string, CachedPassword>();
const pendingReads = new Map<string, Promise<string>>();

function getClient(region: string): SecretsManagerClient {
  let client = clients.get(region);
  if (!client) {
    client = new SecretsManagerClient({ region });
    clients.set(region, client);
  }
  return client;
}

async function readPassword(secretArn: string, region: string): Promise<string> {
  const cached = passwords.get(secretArn);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  let pending = pendingReads.get(secretArn);
  if (!pending) {
    pending = (async () => {
      const response = await getClient(region).send(
        new GetSecretValueCommand({ SecretId: secretArn }),
      );
      if (!response.SecretString) {
        throw new Error('The RDS-managed database secret has no string value');
      }

      let secret: unknown;
      try {
        secret = JSON.parse(response.SecretString);
      } catch (error) {
        throw new Error('The RDS-managed database secret is not valid JSON', { cause: error });
      }

      if (
        typeof secret !== 'object'
        || secret === null
        || !('password' in secret)
        || typeof secret.password !== 'string'
        || secret.password.length === 0
      ) {
        throw new Error('The RDS-managed database secret has no password field');
      }

      passwords.set(secretArn, {
        value: secret.password,
        expiresAt: Date.now() + cacheDurationMs,
      });
      return secret.password;
    })();
    pendingReads.set(secretArn, pending);
  }

  try {
    return await pending;
  } finally {
    if (pendingReads.get(secretArn) === pending) pendingReads.delete(secretArn);
  }
}

export function createRdsPasswordProvider(secretArn: string): () => Promise<string> {
  const match = secretArnPattern.exec(secretArn);
  if (!match) {
    throw new Error('DATABASE_SECRET_ARN must be a Secrets Manager ARN');
  }

  const region = match[1];
  if (!region) throw new Error('DATABASE_SECRET_ARN does not include a Region');
  return () => readPassword(secretArn, region);
}

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { DecryptCommand, GenerateDataKeyCommand, KMSClient } from '@aws-sdk/client-kms';
import type { EncryptedPayload, KeyProvider } from './key-provider.js';

const algorithm = 'aes-256-gcm';
const encryptionContext = { application: 'LockA-Medical-Passport' };

export class AwsKmsKeyProvider implements KeyProvider {
  private readonly client: KMSClient;

  constructor(private readonly keyId: string, region: string) {
    this.client = new KMSClient({ region });
  }

  async encrypt(plaintext: Buffer): Promise<EncryptedPayload> {
    const generated = await this.client.send(new GenerateDataKeyCommand({
      KeyId: this.keyId,
      KeySpec: 'AES_256',
      EncryptionContext: encryptionContext,
    }));
    if (!generated.Plaintext || !generated.CiphertextBlob || !generated.KeyId) {
      throw new Error('AWS KMS did not return the required envelope key material');
    }

    const dataKey = Buffer.from(generated.Plaintext);
    try {
      const iv = randomBytes(12);
      const cipher = createCipheriv(algorithm, dataKey, iv);
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      return {
        ciphertext,
        iv,
        tag: cipher.getAuthTag(),
        wrappedKey: Buffer.from(generated.CiphertextBlob),
        wrapIv: Buffer.alloc(0),
        wrapTag: Buffer.alloc(0),
        keyId: generated.KeyId,
      };
    } finally {
      dataKey.fill(0);
      generated.Plaintext.fill(0);
    }
  }

  async decrypt(payload: EncryptedPayload): Promise<Buffer> {
    const result = await this.client.send(new DecryptCommand({
      CiphertextBlob: payload.wrappedKey,
      KeyId: payload.keyId,
      EncryptionContext: encryptionContext,
    }));
    if (!result.Plaintext) throw new Error('AWS KMS did not return plaintext envelope key material');
    const dataKey = Buffer.from(result.Plaintext);
    try {
      const decipher = createDecipheriv(algorithm, dataKey, payload.iv);
      decipher.setAuthTag(payload.tag);
      return Buffer.concat([decipher.update(payload.ciphertext), decipher.final()]);
    } finally {
      dataKey.fill(0);
      result.Plaintext.fill(0);
    }
  }
}

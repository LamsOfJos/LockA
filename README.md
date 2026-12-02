# LockA Medical Passport

LockA is a Pi Network app for patients to store encrypted medical records and approve access by healthcare providers. Pi is used for authentication and app access. Medical records and consent decisions stay in the LockA application database and encrypted vault; they are not written to a public blockchain.

## Sign-in

Pi Browser sign-in is the primary option. The client requests the Pi username scope and sends the SDK access token to the API, which verifies it with `GET https://api.minepi.com/v2/me`. The API issues a short-lived LockA bearer token tied to an internal account ID. Users can also sign in with a six-digit email code. Once signed in, users can verify and link both methods to the same account. Email codes expire after five minutes, are single-use, and have an attempt limit.

Email delivery uses Resend's HTTP API. Set `RESEND_API_KEY` and `EMAIL_FROM` on the server and verify the sender domain with the email provider. These values are never exposed to the client.

## Healthcare provider and patient access flow

- A provider applies with their name, institution, profession, and optional license and country details. A LockA admin approves or rejects the application.
- The initial admin is the verified Pi UID configured as `BOOTSTRAP_ADMIN_PI_UID`. After authenticating, that identity receives the first admin membership. Additional admins are invited by Pi UID; only the initial admin can approve invitations.
- A patient creates a random five-minute discovery token. The app displays it as a QR code. It contains no Pi wallet address or medical data. A provider scans it with the in-app camera scanner or enters the code manually.
- The provider submits a purpose, requested record categories, and read/write scope. The patient must approve before a provider can read or amend those categories. Patients can reject or revoke access. Access expires after 30 days.
- Providers and patients can upload PDF, JPG, or PNG medical reports up to 15 MB. Uploads include a record type, tags, and optional test name, result summary, date, and notes. Patients can find reports by title or tag and download the original file.
- The original report and its filename, tags, and clinical details are encrypted by the server-side vault before storage. PostgreSQL stores access-control fields, broad record category, encrypted-object references, content hashes, and file sizes; it does not store report text or tags in plaintext. Amendments append a new version and audit event.
- The app includes an in-app notification inbox for access requests and record changes.

## Run locally

Use Node.js 20 or later and PostgreSQL. Configure `server/.env` from `.env.example`, then run:

```sh
cd server
npm install
npm run db:migrate
npm run dev
```

In another terminal:

```sh
cd client
npm install
npm run dev
```

The Vite client defaults to `http://localhost:5173` and the API to `http://localhost:4000`. Set `VITE_API_URL` for a different API address and `CORS_ORIGIN` to the client origin. Pi sign-in requires opening the registered app in Pi Browser.

## Production configuration

Set `NODE_ENV=production`, `DATABASE_URL`, `BOOTSTRAP_ADMIN_PI_UID`, `RESEND_API_KEY`, `EMAIL_FROM`, and a unique random `JWT_SECRET` of at least 32 characters. The server refuses production startup when required secrets are missing or development-only vault/scanner settings are selected. Never commit production secrets or put them in client variables.

For production, set `VAULT_STORAGE_DRIVER=s3`, `VAULT_S3_BUCKET`, and `VAULT_S3_REGION`; set `VAULT_KEY_PROVIDER=aws-kms` and `AWS_KMS_KEY_ID`; and set `MALWARE_SCANNER_DRIVER=clamav` and `CLAMAV_HOST`. Set `AWS_KMS_REGION` if the key is in another region. Prefer an instance/task IAM role. If S3 credentials are used, keep both keys in the deployment secret store. Production startup refuses local-only storage, local keys, or a disabled/unconfigured scanner.

Use a private S3 bucket with public access blocked, versioning enabled, and a bucket policy requiring TLS. Grant the app role only `s3:GetObject` and `s3:PutObject` for the vault prefix plus `kms:GenerateDataKey` and `kms:Decrypt` on the symmetric KMS key. The app encrypts every object with a random AES-256-GCM data key wrapped by AWS KMS, then sends the ciphertext to S3, which also applies S3-managed AES-256 server-side encryption.

ClamAV must run on the same host or an isolated private network/VPC. Its TCP protocol does not encrypt or authenticate clients, so never expose port 3310 to the public internet. The app uses ClamAV `INSTREAM` to scan uploaded bytes before encryption or storage; if scanning is unavailable, uploads are rejected. ClamAV needs substantial memory for its signature database. The repository includes `docker-compose.clamav.yml` for local development; for production, run the daemon as a private service with persistent signature data and sufficient memory.

Run `npm run db:migrate` before deploying the API. Before switching a deployment with existing local-vault records, pause API writes, back up the local vault and database, keep the old key as `LEGACY_VAULT_MASTER_KEY`, configure S3/KMS, and run `npm run vault:migrate:s3`. The migration re-encrypts referenced local objects with KMS and updates their database pointers. Keep the original vault and legacy key until you verify migrated records and backups.

Pi Mainnet registration is selected for this app. Pi Developer registration and domain verification could not be completed from this environment because the Pi Developers MCP endpoint was unavailable. Production registration requires Pi Developer authorization and a public HTTPS deployment.

## Pi payments and tips

Automated user-to-user tips are disabled in the Production app. Pi's user-to-app payment flow charges the app, while app-to-user payouts are currently limited to Testnet in Pi's payment guidance. Do not simulate direct tips through an app wallet. Revisit payouts after Pi enables and LockA validates the required Mainnet flow. The Production UI states this limitation.

## Stack

- React, Vite, and Pi SDK 2.0
- Fastify TypeScript API and PostgreSQL
- Encrypted vault adapter, append-only record versions, and audit logs
- Resend email delivery for one-time sign-in codes

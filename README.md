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

Use a private S3 bucket with public access blocked, versioning enabled, and a bucket policy requiring TLS. Grant the app role only `s3:GetObject` and `s3:PutObject` for the vault prefix plus `kms:GenerateDataKey` and `kms:Decrypt` on the symmetric KMS key. The app encrypts every object with a random AES-256-GCM data key wrapped by AWS KMS, then sends the ciphertext to S3, which also applies default KMS server-side encryption.

ClamAV must run on the same host or an isolated private network/VPC. Its TCP protocol does not encrypt or authenticate clients, so never expose port 3310 to the public internet. The app uses ClamAV `INSTREAM` to scan uploaded bytes before encryption or storage; if scanning is unavailable, uploads are rejected. ClamAV needs substantial memory for its signature database. The repository includes `docker-compose.clamav.yml` for local development; for production, run the daemon as a private service with persistent signature data and sufficient memory.

Run `npm run db:migrate` before deploying the API. Before switching a deployment with existing local-vault records, pause API writes, back up the local vault and database, keep the old key as `LEGACY_VAULT_MASTER_KEY`, configure S3/KMS, and run `npm run vault:migrate:s3`. The migration re-encrypts referenced local objects with KMS and updates their database pointers. Keep the original vault and legacy key until you verify migrated records and backups.

Pi Mainnet registration is selected for this app. Pi Developer registration and domain verification could not be completed from this environment because the Pi Developers MCP endpoint was unavailable. Production registration requires Pi Developer authorization and a public HTTPS deployment.

## Hackathon demo deployment

For a synthetic-data demo, the frontend can run on Vercel and the API plus ClamAV can run as containers on one x86_64 EC2 host. The current `clamav/clamav:stable` image is published for AMD64, so use an x86_64 host unless you build and maintain a separate ARM64 ClamAV image. PostgreSQL remains on a private, single-AZ RDS instance and medical-file objects use a private S3 bucket with KMS encryption. This is a lower-cost, single-host demo topology, not a highly available production design; do not use it for real patient records.

The checked AWS public-price estimate for `eu-north-1` is about $64.98/month before log ingestion, internet data transfer, S3 requests, backup growth, and other usage: one `t3.medium` EC2 host, 20 GB gp3 EC2 storage, one in-use public IPv4 address, one `db.t4g.small` Single-AZ PostgreSQL instance with 20 GB gp3, one customer-managed KMS key, one Secrets Manager secret, and an assumed 10 GB of S3 Standard storage. Prices and workload needs can change; use the [AWS Pricing Calculator](https://calculator.aws/) before creating resources. The smaller `t3.small` EC2 host has only 2 GiB RAM and is not recommended for running both the API and ClamAV. For a strict spend ceiling, use standard CPU credit mode and monitor performance; T3 unlimited-mode surplus CPU credits can add charges.

### Frontend on Vercel

Create a Vercel project with the `client` directory as its root. Set `VITE_API_URL` to the HTTPS API origin, for example `https://api.your-domain.example`, then deploy. `client/vercel.json` sets the Vite build output and SPA fallback. Register the frontend's public HTTPS domain with Pi Developers; Pi Mainnet sign-in does not require the API itself to be hosted on AWS.

### Demo API on EC2

The CloudFormation package for this demo is in [`deployment/aws-demo/`](./deployment/aws-demo/README.md). It provisions the network, EC2 host, private PostgreSQL, KMS key, and private S3 bucket; no resources are created until you explicitly run its deployment script.

1. Use an x86_64 EC2 host with an instance profile. Keep SSH closed and use Systems Manager Session Manager for administration. Allow inbound TCP 80/443 to the host for Caddy's HTTPS endpoint; do not publish API port 4000 or ClamAV port 3310 to the host or internet. Configure the instance's IMDSv2 response hop limit for container credential access, and scope the instance role to the required S3 bucket prefix, KMS key, and Systems Manager actions.
2. Put RDS in private subnets in a DB subnet group spanning at least two Availability Zones, even though this demo database is Single-AZ. Its security group should allow TCP 5432 only from the EC2 app security group. Keep public access disabled and require TLS for PostgreSQL connections.
3. Point an API DNS name to the EC2 public IP and allow ports 80/443 so Caddy can provision and renew HTTPS certificates. Use a reserved public IP if the API DNS record must stay stable across host replacement.
4. On the host, install Docker Engine and the Compose plugin, copy the server directory, and create `server/.env` from `.env.example`. Set production values for `DATABASE_URL` (use the private RDS endpoint, the generated master username, and `sslmode=require`; omit the password), `DATABASE_SECRET_ARN` (the RDS-managed secret ARN), `JWT_SECRET`, `BOOTSTRAP_ADMIN_PI_UID`, `RESEND_API_KEY`, `EMAIL_FROM`, `CORS_ORIGIN`, `API_DOMAIN`, `VAULT_S3_BUCKET`, `VAULT_S3_REGION=eu-north-1`, `AWS_KMS_KEY_ID`, and `AWS_KMS_REGION=eu-north-1`. The API retrieves the current database password from Secrets Manager when it opens a connection, so RDS password rotation does not leave a stale password in `.env`. Use the EC2 role for AWS access instead of static AWS keys. Keep `.env` out of source control and restrict it to the service operator (for example, file mode `0600`).
5. From `server/`, build the containers, apply the database migrations, and start the demo stack:

   ```sh
   docker compose -f docker-compose.demo.yml build
   docker compose -f docker-compose.demo.yml run --rm api node dist/db/migrate.js
   docker compose -f docker-compose.demo.yml up -d
   ```

6. Set Vercel's `VITE_API_URL` to the API HTTPS origin and set the API's `CORS_ORIGIN` to the exact Vercel frontend origin(s). Verify the API at `https://<API_DOMAIN>/health` and test Pi sign-in from the registered frontend domain in Pi Browser.

The single EC2 host and Single-AZ database are single points of failure. Keep the demo on synthetic data, monitor AWS Settings for spend, and delete or stop resources when they are no longer needed; stopping EC2 does not stop RDS, storage, or all networking charges.

## Pi payments and tips

Automated user-to-user tips are disabled in the Production app. Pi's user-to-app payment flow charges the app, while app-to-user payouts are currently limited to Testnet in Pi's payment guidance. Do not simulate direct tips through an app wallet. Revisit payouts after Pi enables and LockA validates the required Mainnet flow. The Production UI states this limitation.

## Stack

- React, Vite, and Pi SDK 2.0
- Fastify TypeScript API and PostgreSQL
- Encrypted vault adapter, append-only record versions, and audit logs
- Resend email delivery for one-time sign-in codes

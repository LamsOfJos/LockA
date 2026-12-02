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

Set `NODE_ENV=production`, `DATABASE_URL`, `BOOTSTRAP_ADMIN_PI_UID`, `RESEND_API_KEY`, `EMAIL_FROM`, a unique random `JWT_SECRET` of at least 32 characters, and a unique 32-byte hex `VAULT_MASTER_KEY`. The server refuses production startup when required secrets are missing or the development placeholders are used. Never commit production secrets or put them in client variables.

Run `npm run db:migrate` before deploying the API. Set `CORS_ORIGIN` to the deployed frontend origin. Keep `VAULT_LOCAL_PATH` on a durable, access-controlled encrypted volume and back up both the vault data and its master key. The current vault adapter is local filesystem storage with AES-256-GCM envelope encryption. Before handling real medical records at scale, replace it with a durable managed object store and managed key service, add malware scanning for uploads, and validate backups and recovery.

Pi Mainnet registration is selected for this app. Pi Developer registration and domain verification could not be completed from this environment because the Pi Developers MCP endpoint was unavailable. Production registration requires Pi Developer authorization and a public HTTPS deployment.

## Pi payments and tips

Automated user-to-user tips are disabled in the Production app. Pi's user-to-app payment flow charges the app, while app-to-user payouts are currently limited to Testnet in Pi's payment guidance. Do not simulate direct tips through an app wallet. Revisit payouts after Pi enables and LockA validates the required Mainnet flow. The Production UI states this limitation.

## Stack

- React, Vite, and Pi SDK 2.0
- Fastify TypeScript API and PostgreSQL
- Encrypted vault adapter, append-only record versions, and audit logs
- Resend email delivery for one-time sign-in codes

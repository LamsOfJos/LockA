# LockA AWS demo deployment

This CloudFormation package provisions the previously agreed hackathon topology: a public x86_64 EC2 API/ClamAV host, private Single-AZ PostgreSQL, a private encrypted S3 vault, and a customer-managed KMS key. The frontend remains on Vercel. This is a cost-conscious synthetic-data demo, not a production or patient-data environment.

No AWS resources have been created by preparing these files. `deploy.sh` refuses to run without `--execute`, billing and CloudTrail confirmations, and a typed confirmation after displaying the CloudFormation change set.

## Before deployment

1. In AWS Settings, confirm the project's selected Region is `eu-north-1` and check AWS Settings > Billing for the current plan, spend limit, and remaining headroom. The earlier approximately $100 credit figure and $64.98/month estimate are historical, not live billing data or a quote. Actual costs can be higher due to CloudWatch logs, KMS requests, snapshots, transfer, storage growth, and usage. Recheck the [AWS Pricing Calculator](https://calculator.aws/).
2. Verify CloudTrail is recording CloudFormation management events. The deploy script asks you to confirm this but does not change or configure CloudTrail.
3. Check that the VPC CIDR in `parameters.json` does not overlap your VPN, office, or other connected networks. The script checks currently visible VPC ranges, but cannot know about private networks not represented in AWS. Change the CIDRs before deployment if needed.
4. Confirm the two Availability Zones are different and available in your project. The script checks their availability.
5. Confirm the project can create EC2, VPC, RDS PostgreSQL, KMS, S3, Secrets Manager, CloudWatch Logs, IAM roles, and Elastic IP resources. The current AWS CLI login in the preparation environment was expired, so account plan, service availability, current PostgreSQL version, and resource inventory could not be rechecked.
6. Prepare a public DNS name for the API, such as `api.example.com`, and know the exact Vercel frontend origin for CORS. These names and application secrets are intentionally not CloudFormation parameters.

The default network uses `10.40.0.0/16`, with `10.40.1.0/24` public and `10.40.11.0/24` plus `10.40.12.0/24` private. Those are examples only; confirm they do not conflict before using them.

## Deploy

Requirements: AWS CLI v2 with a valid project profile, Python 3, and an identity permitted to create the listed stack resources. The script pins the Region to `eu-north-1`, refuses an existing stack name, checks VPC and subnet CIDRs, queries the latest available PostgreSQL version at deploy time, and verifies that the configured DB class is orderable for that version. It does not install software or create resources until the final confirmation.

From this directory, provide the actual model identifier for the RDS skill attribution tag and use a new stack name:

```sh
GENERATION_MODEL='<actual-model-id>' bash deploy.sh --execute locka-demo
```

Set `AWS_PROFILE` if the intended profile is not the CLI default. The script also asks you to confirm current billing headroom and CloudTrail recording, creates and displays a CloudFormation change set without creating resources, and then requires typing `EXECUTE locka-demo` to run it. Review the change set and charges before approving it.

`parameters.json` contains non-secret defaults. Edit it for your CIDRs, AZs, database class, or S3 prefix as needed. Do not put passwords, API keys, or tokens in that file. `GenerationModel` must be an accurate model identifier; do not leave it blank or invent a value.

## Configure and start the API

1. Create an A record for the API domain pointing to the stack's `ApiPublicIp` output. This is an Elastic IP, so it remains stable while the stack exists.
2. Connect to the EC2 host with Systems Manager Session Manager; SSH is not open. Install Docker Engine and the Docker Compose plugin using the current Amazon Linux 2023/Docker instructions.
3. Copy the repository's `server/` directory to the host. Create `server/.env` from `.env.example`, protect it (for example `chmod 600 .env`), and set:
   - `NODE_ENV=production`
   - `DATABASE_URL=postgresql://locka_owner@<private-endpoint>:5432/locka?sslmode=require` (no password in this URL)
   - `DATABASE_SECRET_ARN=<DatabaseSecretArn output>`
   - `JWT_SECRET` to a unique random value of at least 32 characters
   - `BOOTSTRAP_ADMIN_PI_UID`, `RESEND_API_KEY`, and `EMAIL_FROM`
   - `CORS_ORIGIN` to the exact Vercel frontend origin(s), without a trailing slash
   - `API_DOMAIN` to the API DNS name
   - `VAULT_S3_BUCKET=<VaultBucketName output>`, `VAULT_S3_REGION=eu-north-1`, and `VAULT_S3_PREFIX=<VaultPrefix output>`
   - `VAULT_STORAGE_DRIVER=s3`, `VAULT_KEY_PROVIDER=aws-kms`, `AWS_KMS_KEY_ID=<KmsKeyArn output>`, and `AWS_KMS_REGION=eu-north-1`
   - `MALWARE_SCANNER_DRIVER=clamav` and `CLAMAV_HOST=clamav`

   The API role uses temporary EC2 credentials for S3, KMS, and Secrets Manager; do not add static AWS keys. The API retrieves the current RDS-managed master password when opening a database connection, so the seven-day RDS password rotation does not leave a stale database password in `.env`. This demo grants that master-secret access to the API host; use a separate least-privilege application database role before any production use.
4. From `server/`, build the containers, apply the schema, and start the stack:

   ```sh
   docker compose -f docker-compose.demo.yml build
   docker compose -f docker-compose.demo.yml run --rm api node dist/db/migrate.js
   docker compose -f docker-compose.demo.yml up -d
   ```

   The runtime image includes compiled code and SQL migration files. Port 4000 and ClamAV port 3310 remain internal to the Compose network.
5. Set Vercel's `VITE_API_URL` to `https://<API_DOMAIN>` and redeploy. Register the public frontend domain with Pi Developers. Verify `https://<API_DOMAIN>/health` and test Pi sign-in from Pi Browser.
6. Run `bash verify.sh locka-demo` from this directory. It checks the deployed network rules, private routes, encryption, backups, RDS log encryption, and S3 controls. Review the actual values in [outputs.md](./outputs.md).

## Cost and teardown

The reference configuration is an EC2 `t3.medium`, 20 GB gp3 root disk, one Elastic IP, and an RDS `db.t4g.small` Single-AZ instance with 20 GB gp3 storage. It includes a dedicated KMS key, an RDS-managed Secrets Manager secret, PostgreSQL logs, and 7-day backups/Performance Insights. The earlier estimate was about $64.98/month before variable charges; confirm current pricing before deployment. No NAT gateway or load balancer is created. The EC2 instance and RDS database are billed independently; stopping EC2 does not stop RDS, storage, backups, or all other charges.

S3 server access logging is deliberately omitted for this synthetic-data demo to limit ongoing cost and retained request metadata. The public EC2 route and this logging exception are explicit design choices, not production security defaults.

The database, S3 bucket and policy, KMS key, and database log group use `DeletionPolicy: Retain`. Deleting the stack alone will leave these data resources behind; the retained RDS instance also depends on its subnet group, VPC, and security groups. To fully clean up:

1. Back up anything you need. In RDS, disable deletion protection, then delete the database. Choose a final snapshot only if you intend to retain it and accept its storage cost; the RDS-managed secret is deleted with the database.
2. Empty the versioned S3 bucket, including old object versions and delete markers. Remove its retained bucket policy, then delete the bucket.
3. Delete the CloudFormation stack. If deletion is blocked because a retained resource still has a dependency, resolve that dependency in the console and retry; do not force-delete data resources.
4. After confirming no retained database, bucket, or logs need the key, schedule deletion of the retained customer-managed KMS key. Delete the retained PostgreSQL CloudWatch log group if it is no longer needed.

Retained resources may continue to incur storage, log, or key charges even after stack deletion. Do not disable or schedule deletion of the KMS key while encrypted data still depends on it.

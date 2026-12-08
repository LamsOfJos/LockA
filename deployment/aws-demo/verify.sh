#!/usr/bin/env bash
set -euo pipefail

REGION="eu-north-1"
if [[ $# -ne 1 || ! "$1" =~ ^[A-Za-z][A-Za-z0-9-]{1,49}$ ]]; then
  printf 'Usage: %s STACK_NAME\n' "$0" >&2
  exit 2
fi
STACK_NAME="$1"

command -v aws >/dev/null 2>&1 || {
  printf 'Required command not found: aws\n' >&2
  exit 1
}
command -v python3 >/dev/null 2>&1 || {
  printf 'Required command not found: python3\n' >&2
  exit 1
}

AWS_ARGS=(--region "$REGION")
if [[ -n "${AWS_PROFILE:-}" ]]; then
  AWS_ARGS+=(--profile "$AWS_PROFILE")
fi

STACK="$(aws "${AWS_ARGS[@]}" cloudformation describe-stacks --stack-name "$STACK_NAME" \
  --query 'Stacks[0].Outputs' --output json)"

output() {
  python3 - "$STACK" "$1" <<'PY'
import json
import sys

outputs = {item["OutputKey"]: item["OutputValue"] for item in json.loads(sys.argv[1])}
try:
    print(outputs[sys.argv[2]])
except KeyError:
    raise SystemExit(f"Stack output is missing: {sys.argv[2]}")
PY
}

INSTANCE_ID="$(output ApiInstanceId)"
DATABASE_ID="$(output DatabaseInstanceIdentifier)"
DATABASE_PARAMETER_GROUP="$(output DatabaseParameterGroupName)"
DATABASE_SUBNET_GROUP="$(output DatabaseSubnetGroupName)"
APP_SG="$(output AppSecurityGroupId)"
DATABASE_SG="$(output DatabaseSecurityGroupId)"
SUBNET_A="$(output PrivateSubnetAId)"
SUBNET_B="$(output PrivateSubnetBId)"
DATABASE_SECRET_ARN="$(output DatabaseSecretArn)"
KMS_KEY_ARN="$(output KmsKeyArn)"
BUCKET="$(output VaultBucketName)"
PUBLIC_IP="$(output ApiPublicIp)"

INSTANCE="$(aws "${AWS_ARGS[@]}" ec2 describe-instances --instance-ids "$INSTANCE_ID" --output json)"
SECURITY_GROUPS="$(aws "${AWS_ARGS[@]}" ec2 describe-security-groups \
  --group-ids "$APP_SG" "$DATABASE_SG" --output json)"
DATABASE="$(aws "${AWS_ARGS[@]}" rds describe-db-instances \
  --db-instance-identifier "$DATABASE_ID" --output json)"
TLS_PARAMETERS="$(aws "${AWS_ARGS[@]}" rds describe-db-parameters \
  --db-parameter-group-name "$DATABASE_PARAMETER_GROUP" \
  --query 'Parameters[?ParameterName==`rds.force_ssl`]' --output json)"
SUBNET_GROUP="$(aws "${AWS_ARGS[@]}" rds describe-db-subnet-groups \
  --db-subnet-group-name "$DATABASE_SUBNET_GROUP" --output json)"
ROUTES_A="$(aws "${AWS_ARGS[@]}" ec2 describe-route-tables \
  --filters "Name=association.subnet-id,Values=$SUBNET_A" --output json)"
ROUTES_B="$(aws "${AWS_ARGS[@]}" ec2 describe-route-tables \
  --filters "Name=association.subnet-id,Values=$SUBNET_B" --output json)"
PUBLIC_ACCESS="$(aws "${AWS_ARGS[@]}" s3api get-public-access-block \
  --bucket "$BUCKET" --output json)"
ENCRYPTION="$(aws "${AWS_ARGS[@]}" s3api get-bucket-encryption \
  --bucket "$BUCKET" --output json)"
VERSIONING="$(aws "${AWS_ARGS[@]}" s3api get-bucket-versioning \
  --bucket "$BUCKET" --output json)"
BUCKET_POLICY="$(aws "${AWS_ARGS[@]}" s3api get-bucket-policy \
  --bucket "$BUCKET" --output json)"
KMS_KEY="$(aws "${AWS_ARGS[@]}" kms describe-key --key-id "$KMS_KEY_ARN" --output json)"
LOG_GROUP="$(aws "${AWS_ARGS[@]}" logs describe-log-groups \
  --log-group-name-prefix "/aws/rds/instance/$DATABASE_ID/postgresql" --output json)"

python3 - "$INSTANCE" "$SECURITY_GROUPS" "$DATABASE" "$TLS_PARAMETERS" "$SUBNET_GROUP" \
  "$ROUTES_A" "$ROUTES_B" "$PUBLIC_ACCESS" "$ENCRYPTION" "$VERSIONING" \
  "$BUCKET_POLICY" "$KMS_KEY" "$LOG_GROUP" "$APP_SG" "$DATABASE_SG" \
  "$SUBNET_A" "$SUBNET_B" "$DATABASE_SECRET_ARN" "$KMS_KEY_ARN" "$PUBLIC_IP" <<'PY'
import json
import sys

(
    instance_json,
    security_groups_json,
    database_json,
    tls_parameters_json,
    subnet_group_json,
    routes_a_json,
    routes_b_json,
    public_access_json,
    encryption_json,
    versioning_json,
    bucket_policy_json,
    kms_json,
    log_group_json,
    app_sg_id,
    database_sg_id,
    subnet_a_id,
    subnet_b_id,
    secret_arn,
    key_arn,
    public_ip,
) = sys.argv[1:]

instance = json.loads(instance_json)["Reservations"][0]["Instances"][0]
assert instance["State"]["Name"] == "running", "EC2 API host is not running"
assert instance["PublicIpAddress"] == public_ip, "EC2 host is not using the stack Elastic IP"
assert instance["MetadataOptions"]["HttpTokens"] == "required", "EC2 IMDSv2 is not required"
assert instance["MetadataOptions"]["HttpPutResponseHopLimit"] == 2, "EC2 container credential hop limit is not 2"

groups = {item["GroupId"]: item for item in json.loads(security_groups_json)["SecurityGroups"]}
app_rules = groups[app_sg_id]["IpPermissions"]
app_ports = set()
for rule in app_rules:
    assert rule["IpProtocol"] == "tcp", "Unexpected public API security-group protocol"
    assert rule.get("FromPort") == rule.get("ToPort"), "Unexpected public API port range"
    port = rule["FromPort"]
    assert port in (80, 443), f"Unexpected public API ingress port {port}"
    assert not rule.get("Ipv6Ranges"), "Unexpected public API IPv6 ingress"
    assert [item["CidrIp"] for item in rule.get("IpRanges", [])] == ["0.0.0.0/0"], \
        f"Unexpected source range for public API port {port}"
    app_ports.add(port)
assert app_ports == {80, 443}, "Public API ingress must contain only ports 80 and 443"

database_rules = groups[database_sg_id]["IpPermissions"]
assert len(database_rules) == 1, "Database security group must have exactly one ingress rule"
database_rule = database_rules[0]
assert database_rule["IpProtocol"] == "tcp" and database_rule.get("FromPort") == 5432 \
    and database_rule.get("ToPort") == 5432, "Database ingress must be TCP 5432"
assert [item["GroupId"] for item in database_rule.get("UserIdGroupPairs", [])] == [app_sg_id], \
    "Database ingress must come only from the API security group"
assert not database_rule.get("IpRanges") and not database_rule.get("Ipv6Ranges"), \
    "Database ingress must not use CIDR ranges"

database = json.loads(database_json)["DBInstances"][0]
assert database["DBInstanceStatus"] == "available", "RDS instance is not available"
assert database["PubliclyAccessible"] is False, "RDS instance is publicly accessible"
assert database["MultiAZ"] is False, "Demo database is expected to be Single-AZ"
assert database["StorageEncrypted"] is True, "RDS storage encryption is not enabled"
assert database["KmsKeyId"] == key_arn, "RDS is not encrypted with the stack KMS key"
assert database["StorageType"] == "gp3", "RDS storage is not gp3"
assert database["BackupRetentionPeriod"] == 7, "RDS backup retention is not seven days"
assert database["DeletionProtection"] is True, "RDS deletion protection is disabled"
assert database["PerformanceInsightsEnabled"] is True, "Performance Insights is not enabled"
assert database["PerformanceInsightsRetentionPeriod"] == 7, "Performance Insights retention is not seven days"
assert "postgresql" in database["EnabledCloudwatchLogsExports"], "PostgreSQL log export is not enabled"
assert database["MasterUserSecret"]["SecretArn"] == secret_arn, "RDS master secret output does not match the instance"
assert database["MasterUserSecret"]["KmsKeyId"] == key_arn, "RDS master secret is not encrypted with the stack KMS key"
tls_parameters = json.loads(tls_parameters_json)
assert any(
    item.get("ParameterName") == "rds.force_ssl" and item.get("ParameterValue") == "1"
    for item in tls_parameters
), "PostgreSQL TLS enforcement is not configured"

subnets = json.loads(subnet_group_json)["DBSubnetGroups"][0]["Subnets"]
subnet_ids = {item["SubnetIdentifier"] for item in subnets}
zones = {item["SubnetAvailabilityZone"]["Name"] for item in subnets}
assert subnet_ids == {subnet_a_id, subnet_b_id}, "DB subnet group does not contain both private subnets"
assert len(zones) == 2, "DB subnets are not in different Availability Zones"

for routes_json in (routes_a_json, routes_b_json):
    route_tables = json.loads(routes_json)["RouteTables"]
    assert len(route_tables) == 1, "Private subnet must have exactly one associated route table"
    for route in route_tables[0]["Routes"]:
        assert not route.get("NatGatewayId"), "Private subnet unexpectedly routes through a NAT gateway"
        assert not (route.get("GatewayId") or "").startswith("igw-"), \
            "Private subnet unexpectedly routes through an internet gateway"
        assert route.get("DestinationCidrBlock") != "0.0.0.0/0", \
            "Private subnet unexpectedly has an IPv4 default route"
        assert route.get("DestinationIpv6CidrBlock") != "::/0", \
            "Private subnet unexpectedly has an IPv6 default route"

public_access = json.loads(public_access_json)["PublicAccessBlockConfiguration"]
assert all(public_access.get(key) is True for key in (
    "BlockPublicAcls", "BlockPublicPolicy", "IgnorePublicAcls", "RestrictPublicBuckets"
)), "S3 public access block settings are incomplete"
encryption = json.loads(encryption_json)["ServerSideEncryptionConfiguration"]["Rules"][0]
assert encryption["ApplyServerSideEncryptionByDefault"]["SSEAlgorithm"] == "aws:kms", \
    "S3 default encryption is not SSE-KMS"
assert encryption["ApplyServerSideEncryptionByDefault"]["KMSMasterKeyID"] == key_arn, \
    "S3 bucket is not encrypted with the stack KMS key"
assert json.loads(versioning_json).get("Status") == "Enabled", "S3 versioning is not enabled"

policy = json.loads(json.loads(bucket_policy_json)["Policy"])
assert any(
    statement.get("Effect") == "Deny"
    and statement.get("Condition", {}).get("Bool", {}).get("aws:SecureTransport") in (False, "false")
    for statement in policy["Statement"]
), "S3 bucket policy does not deny insecure transport"

key = json.loads(kms_json)["KeyMetadata"]
assert key["KeyState"] == "Enabled" and key["KeyManager"] == "CUSTOMER", \
    "KMS key is not an enabled customer-managed key"
log_groups = json.loads(log_group_json)["logGroups"]
assert len(log_groups) == 1, "Expected exactly one PostgreSQL CloudWatch log group"
assert log_groups[0].get("kmsKeyId") == key_arn, "PostgreSQL CloudWatch Logs are not encrypted with the stack KMS key"
assert log_groups[0].get("retentionInDays") == 7, "PostgreSQL CloudWatch Logs retention is not seven days"

print("Verified: EC2 IMDSv2, public API ports, private RDS ingress and routes, RDS encryption/TLS/logging settings, S3 privacy/encryption/versioning, and KMS log encryption.")
PY

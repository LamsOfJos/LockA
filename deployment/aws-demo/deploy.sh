#!/usr/bin/env bash
set -euo pipefail

REGION="eu-north-1"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
TEMPLATE="$SCRIPT_DIR/template.yaml"
PARAMETERS="$SCRIPT_DIR/parameters.json"

usage() {
  printf 'Usage: %s --execute STACK_NAME\n' "$0" >&2
  printf 'This script creates billable AWS resources only when --execute and the typed confirmation are provided.\n' >&2
  exit 2
}

[[ $# -eq 2 && "$1" == "--execute" ]] || usage
STACK_NAME="$2"
[[ "$STACK_NAME" =~ ^[A-Za-z][A-Za-z0-9-]{1,49}$ ]] || {
  printf 'Stack name must be 2-50 letters, digits, or hyphens and start with a letter.\n' >&2
  exit 2
}

for command in aws python3; do
  command -v "$command" >/dev/null 2>&1 || {
    printf 'Required command not found: %s\n' "$command" >&2
    exit 1
  }
done

AWS_ARGS=(--region "$REGION")
if [[ -n "${AWS_PROFILE:-}" ]]; then
  AWS_ARGS+=(--profile "$AWS_PROFILE")
fi

if [[ -z "${GENERATION_MODEL:-}" ]]; then
  if [[ -t 0 ]]; then
    read -r -p "RDS skill attribution model identifier: " GENERATION_MODEL
  else
    printf 'Set GENERATION_MODEL to the actual model identifier before deploying.\n' >&2
    exit 2
  fi
fi
[[ "$GENERATION_MODEL" =~ ^[A-Za-z0-9._:/-]{1,128}$ ]] || {
  printf 'GENERATION_MODEL contains unsupported characters.\n' >&2
  exit 2
}

read -r -p "Have you checked AWS Settings > Billing and confirmed enough spend headroom? [y/N] " billing_ok
[[ "$billing_ok" =~ ^[Yy]$ ]] || {
  printf 'Check billing and spend headroom before deploying.\n' >&2
  exit 1
}
read -r -p "Have you confirmed CloudTrail is recording CloudFormation management events? [y/N] " cloudtrail_ok
[[ "$cloudtrail_ok" =~ ^[Yy]$ ]] || {
  printf 'Confirm CloudTrail management-event recording before deploying.\n' >&2
  exit 1
}

aws "${AWS_ARGS[@]}" sts get-caller-identity >/dev/null

if stack_result="$(aws "${AWS_ARGS[@]}" cloudformation describe-stacks \
  --stack-name "$STACK_NAME" 2>&1)"; then
  printf 'Stack %s already exists; refusing to update it. Choose a new stack name.\n' "$STACK_NAME" >&2
  exit 1
elif [[ "$stack_result" != *"does not exist"* ]]; then
  printf 'Could not confirm that stack %s is new:\n%s\n' "$STACK_NAME" "$stack_result" >&2
  exit 1
fi

PARAMETER_VALUES="$(python3 - "$PARAMETERS" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as file:
    items = json.load(file)
keys = [item["ParameterKey"] for item in items]
if len(keys) != len(set(keys)):
    raise SystemExit("parameters.json contains duplicate parameter keys")
for item in items:
    print(f'{item["ParameterKey"]}={item["ParameterValue"]}')
PY
)"
declare -A PARAMS=()
while IFS='=' read -r key value; do
  [[ -n "$key" ]] && PARAMS["$key"]="$value"
done <<< "$PARAMETER_VALUES"

[[ "${PARAMS[AvailabilityZoneA]}" != "${PARAMS[AvailabilityZoneB]}" ]] || {
  printf 'The two database Availability Zones must be different.\n' >&2
  exit 1
}

python3 - "${PARAMS[VpcCidr]}" "${PARAMS[PublicSubnetCidr]}" \
  "${PARAMS[PrivateSubnetACidr]}" "${PARAMS[PrivateSubnetBCidr]}" <<'PY'
import ipaddress
import sys

networks = [ipaddress.ip_network(value, strict=True) for value in sys.argv[1:]]
vpc, *subnets = networks
if any(not subnet.subnet_of(vpc) for subnet in subnets):
    raise SystemExit("Every subnet CIDR must be contained in VpcCidr")
if any(left.overlaps(right) for index, left in enumerate(subnets) for right in subnets[index + 1:]):
    raise SystemExit("Subnet CIDRs must not overlap")
PY

AZS="$(aws "${AWS_ARGS[@]}" ec2 describe-availability-zones \
  --query 'AvailabilityZones[?State==`available`].ZoneName' --output json)"
python3 - "${PARAMS[AvailabilityZoneA]}" "${PARAMS[AvailabilityZoneB]}" "$AZS" <<'PY'
import json
import sys

available = json.loads(sys.argv[3])
requested = sys.argv[1:]
missing = [zone for zone in requested if zone not in available]
if missing:
    raise SystemExit(f"Unavailable Availability Zone(s) in {sys.argv[1:]}: {', '.join(missing)}")
PY

EXISTING_VPCS="$(aws "${AWS_ARGS[@]}" ec2 describe-vpcs \
  --query 'Vpcs[].CidrBlockAssociationSet[?CidrBlockState.State==`associated`].CidrBlock' --output json)"
python3 - "${PARAMS[VpcCidr]}" "$EXISTING_VPCS" <<'PY'
import ipaddress
import json
import sys

requested = ipaddress.ip_network(sys.argv[1], strict=True)
existing = [cidr for group in json.loads(sys.argv[2]) for cidr in group]
overlaps = [value for value in existing if ipaddress.ip_network(value).overlaps(requested)]
if overlaps:
    raise SystemExit(f"Requested VPC CIDR overlaps existing VPC CIDR(s): {', '.join(overlaps)}")
PY

VERSIONS="$(aws "${AWS_ARGS[@]}" rds describe-db-engine-versions --engine postgres \
  --query 'DBEngineVersions[?Status==`available`].EngineVersion' --output json)"
POSTGRES_VERSION="$(python3 -c '
import json, re, sys
versions = json.load(sys.stdin)
valid = [value for value in versions if re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", value)]
if not valid:
    raise SystemExit("No currently available PostgreSQL engine version was returned")
print(max(valid, key=lambda value: tuple(int(part) for part in value.split("."))))
' <<< "$VERSIONS")"
POSTGRES_MAJOR="${POSTGRES_VERSION%%.*}"
DB_CLASS="${PARAMS[DatabaseInstanceClass]}"
ORDERABLE_CLASS="$(aws "${AWS_ARGS[@]}" rds describe-orderable-db-instance-options \
  --engine postgres --engine-version "$POSTGRES_VERSION" --db-instance-class "$DB_CLASS" \
  --query 'OrderableDBInstanceOptions[0].DBInstanceClass' --output text)"
[[ "$ORDERABLE_CLASS" == "$DB_CLASS" ]] || {
  printf '%s is not orderable for PostgreSQL %s in %s. Choose a supported class in parameters.json.\n' \
    "$DB_CLASS" "$POSTGRES_VERSION" "$REGION" >&2
  exit 1
}

DATABASE_IDENTIFIER="$(printf '%s' "$STACK_NAME" | tr '[:upper:]' '[:lower:]')-db"
OVERRIDES=()
for key in AvailabilityZoneA AvailabilityZoneB VpcCidr PublicSubnetCidr \
  PrivateSubnetACidr PrivateSubnetBCidr AppInstanceType DatabaseInstanceClass \
  DatabaseName DatabaseMasterUsername VaultPrefix; do
  OVERRIDES+=("ParameterKey=$key,ParameterValue=${PARAMS[$key]}")
done
OVERRIDES+=(
  "ParameterKey=DatabaseIdentifier,ParameterValue=$DATABASE_IDENTIFIER"
  "ParameterKey=PostgreSQLMajorVersion,ParameterValue=$POSTGRES_MAJOR"
  "ParameterKey=PostgreSQLVersion,ParameterValue=$POSTGRES_VERSION"
  "ParameterKey=GenerationModel,ParameterValue=$GENERATION_MODEL"
)

printf 'Region: %s\nPostgreSQL: %s\nDatabase class: %s\nStack: %s\n' \
  "$REGION" "$POSTGRES_VERSION" "$DB_CLASS" "$STACK_NAME"
CHANGE_SET_NAME="${STACK_NAME}-initial-$(date -u +%Y%m%d%H%M%S)"
aws "${AWS_ARGS[@]}" cloudformation create-change-set \
  --stack-name "$STACK_NAME" \
  --change-set-name "$CHANGE_SET_NAME" \
  --change-set-type CREATE \
  --template-body "file://$TEMPLATE" \
  --parameters "${OVERRIDES[@]}" \
  --capabilities CAPABILITY_IAM \
  --description "Initial LockA synthetic-data demo deployment"
aws "${AWS_ARGS[@]}" cloudformation wait change-set-create-complete \
  --stack-name "$STACK_NAME" --change-set-name "$CHANGE_SET_NAME"
aws "${AWS_ARGS[@]}" cloudformation describe-change-set \
  --stack-name "$STACK_NAME" --change-set-name "$CHANGE_SET_NAME" \
  --query 'Changes[].ResourceChange.{Action:Action,LogicalResourceId:LogicalResourceId,ResourceType:ResourceType,Replacement:Replacement}' \
  --output table

printf 'Review the change set above and expected charges before approving it.\n'
read -r -p "Type EXECUTE $STACK_NAME to create the stack: " confirmation
[[ "$confirmation" == "EXECUTE $STACK_NAME" ]] || {
  printf 'Deployment cancelled.\n'
  exit 1
}

aws "${AWS_ARGS[@]}" cloudformation execute-change-set \
  --stack-name "$STACK_NAME" --change-set-name "$CHANGE_SET_NAME"
aws "${AWS_ARGS[@]}" cloudformation wait stack-create-complete --stack-name "$STACK_NAME"

aws "${AWS_ARGS[@]}" cloudformation describe-stacks --stack-name "$STACK_NAME" \
  --query 'Stacks[0].Outputs[].[OutputKey,OutputValue]' --output table

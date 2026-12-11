#!/usr/bin/env bash
# Authorized Cloud Shell only. Never print or access secret values.
set -euo pipefail
set +x
project=reporeview-e7ca4
mode="${1:-check}"
if [[ "$mode" != check && "$mode" != create-missing ]]; then
  echo "Usage: bash check-secrets.sh [check|create-missing]" >&2
  exit 2
fi
command -v gcloud >/dev/null
command -v python3 >/dev/null
names=(
  ADMINERVA_CLASS_TV_PIN_PEPPER
  ADMINERVA_CLASS_TV_PROXY_TOKEN
  ADMINERVA_TV_SOURCE_HMAC_KEY
  ADMINERVA_TV_SESSION_KEY
)
# Permission errors must never trigger creation.
existing="$(gcloud secrets list --project="$project" --format='value(name)' --quiet | sed 's|.*/||')"
missing=()
blocked=0
for name in "${names[@]}"; do
  if ! grep -Fxq "$name" <<< "$existing"; then
    printf '%s: MISSING\n' "$name"
    missing+=("$name")
    continue
  fi
  enabled="$(gcloud secrets versions list "$name" --project="$project" \
    --filter='state=ENABLED' --format='value(name)' --limit=1 --quiet)"
  if [[ -z "$enabled" ]]; then
    printf '%s: EXISTS BUT NO ENABLED VERSION; operator review required\n' "$name"
    blocked=1
  else
    printf '%s: enabled version present (metadata only)\n' "$name"
  fi
done
if (( blocked )); then exit 1; fi
if (( ${#missing[@]} == 0 )); then
  echo "All four resources have an enabled version. Values and IAM bindings not verified."
  exit 0
fi
if [[ "$mode" == check ]]; then
  echo "No changes made. An authorized operator may rerun with create-missing."
  exit 1
fi
echo "This creates only missing Secret Manager resources in $project."
echo "No existing values are changed. It does not grant IAM, deploy or enable TV."
read -r -p "Type CREATE to continue: " confirmation
[[ "$confirmation" == CREATE ]] || exit 1
for name in "${missing[@]}"; do
  python3 -c 'import secrets; print(secrets.token_urlsafe(32), end="")' |
    gcloud secrets create "$name" --project="$project" --replication-policy=automatic \
      --data-file=- --quiet >/dev/null
  printf '%s: created\n' "$name"
done
echo "Secret resources created. Verify runtime IAM bindings and gateway perimeter separately."

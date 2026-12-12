#!/usr/bin/env bash
# Run in the authorized GCP operator's Cloud Shell, not in public CI.
# Creates only the missing native rate-control secret and grants its actual
# runtime service account access to that one secret. Never prints values.
set -euo pipefail
set +x
project=reporeview-e7ca4
region=asia-southeast1
name=ADMINERVA_NATIVE_HANDOFF_RATE_SECRET
mode="${1:-check}"
[[ "$mode" == check || "$mode" == prepare ]] || { echo "Usage: bash setup-native-auth-rate-secret.sh [check|prepare]" >&2; exit 2; }
command -v gcloud >/dev/null
command -v python3 >/dev/null
# Do not assume a default service identity or modify project-wide IAM.
runtime="$(gcloud functions describe nativeClientHandoff --gen2 --region="$region" --project="$project" --format='value(serviceConfig.serviceAccountEmail)' --quiet)"
[[ "$runtime" =~ ^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+\.gserviceaccount\.com$ ]] || { echo "Unable to verify native function runtime identity" >&2; exit 1; }
# A failed list (including IAM denial) must never be interpreted as missing.
existing="$(gcloud secrets list --project="$project" --filter="name:$name" --format='value(name)' --quiet | sed 's|.*/||')"
if ! grep -Fxq "$name" <<< "$existing"; then
  echo "Native rate-control secret: missing"
  if [[ "$mode" == check ]]; then exit 1; fi
  python3 -c 'import secrets; print(secrets.token_hex(48),end="")' |
    gcloud secrets create "$name" --project="$project" --replication-policy=automatic --data-file=- --quiet >/dev/null
  echo "Native rate-control secret created."
fi
enabled="$(gcloud secrets versions list "$name" --project="$project" --filter='state=ENABLED' --format='value(name)' --limit=1 --quiet)"
[[ -n "$enabled" ]] || { echo "Existing secret has no enabled version; recover it explicitly, never rotate automatically." >&2; exit 1; }
echo "Enabled secret version present (metadata only)."
if [[ "$mode" == prepare ]]; then
  gcloud secrets add-iam-policy-binding "$name" --project="$project" --member="serviceAccount:$runtime" --role=roles/secretmanager.secretAccessor --quiet >/dev/null
  echo "Secret-scoped runtime access configured."
fi
echo "No value printed, no function deployment or native admission activated."
echo "Existing network inventory (read only):"
gcloud compute backend-services list --project="$project" --format='table(name,region,securityPolicy)' --quiet || echo "Backend-service inventory unavailable."
gcloud compute security-policies list --project="$project" --format='table(name,type)' --quiet || echo "Security-policy inventory unavailable."
for group in native_client_handoffs native_client_handoff_rate_limits; do
  gcloud firestore fields ttls list --project="$project" --collection-group="$group" --format='table(name,ttlConfig.state)' --quiet || echo "$group TTL inspection unavailable."
done
echo "Do not enable native sign-in until the fixed callable route and trusted source IP are verified."

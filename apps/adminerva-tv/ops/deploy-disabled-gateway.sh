#!/usr/bin/env bash
# Create a new, disabled gateway revision ONLY. Run in authorized Cloud Shell.
# No IAM grants, public routes, DNS changes, billing/API enablement or secret rotation.
set -euo pipefail
set +x
project=reporeview-e7ca4
region=asia-southeast1
service=adminerva-tv-gateway
mode="${1:-check}"
if [[ "$mode" != check && "$mode" != deploy-disabled ]]; then
  echo "Usage: bash deploy-disabled-gateway.sh [check|deploy-disabled]" >&2
  exit 2
fi
command -v gcloud >/dev/null
bash "$(dirname "$0")/check-secrets.sh"
services="$(gcloud run services list --project="$project" --region="$region" \
  --format='value(metadata.name)' --quiet)"
if grep -Fxq "$service" <<< "$services"; then
  echo "Gateway service already exists. Stop and review its current revision; no changes made." >&2
  exit 1
fi
# The operator supplies only non-secret resource identifiers. Secret versions
# are pinned numerically to avoid accidental cookie/PIN key changes.
: "${TV_IMAGE:?Set approved digest-pinned Artifact Registry image}"
: "${TV_ORIGIN:?Set approved dedicated HTTPS origin}"
: "${TV_UPSTREAM:?Set verified private display function Cloud Run origin}"
: "${TV_SERVICE_ACCOUNT:?Set existing dedicated gateway service account email}"
: "${TV_PROXY_VERSION:?Set approved proxy secret version number}"
: "${TV_SOURCE_VERSION:?Set approved source HMAC key version number}"
: "${TV_SESSION_VERSION:?Set approved session key version number}"
[[ "$TV_IMAGE" =~ ^asia-southeast1-docker\.pkg\.dev/reporeview-e7ca4/[a-z0-9._-]+/[a-z0-9._-]+@sha256:[0-9a-f]{64}$ ]] || { echo "Invalid image digest"; exit 2; }
[[ "$TV_ORIGIN" =~ ^https://[a-z0-9][a-z0-9.-]+\.[a-z]{2,}$ && "$TV_ORIGIN" != *.run.app ]] || { echo "Invalid dedicated origin"; exit 2; }
[[ "$TV_UPSTREAM" =~ ^https://[a-z0-9-]+\.run\.app$ && "$TV_UPSTREAM" != "$TV_ORIGIN" ]] || { echo "Invalid private upstream"; exit 2; }
[[ "$TV_SERVICE_ACCOUNT" =~ ^[a-z][a-z0-9-]+@reporeview-e7ca4\.iam\.gserviceaccount\.com$ ]] || { echo "Invalid gateway identity"; exit 2; }
for version in "$TV_PROXY_VERSION" "$TV_SOURCE_VERSION" "$TV_SESSION_VERSION"; do
  [[ "$version" =~ ^[1-9][0-9]*$ ]] || { echo "Secret versions must be numeric"; exit 2; }
done
# Refuse arbitrary upstream origins, including other projects/services.
upstream="$(gcloud functions describe schoolClassTvDisplay --gen2 --project="$project" --region="$region" \
  --format='value(serviceConfig.uri)' --quiet)"
[[ "$upstream" == "$TV_UPSTREAM" ]] || { echo "Upstream does not match deployed display function"; exit 1; }
gcloud iam service-accounts describe "$TV_SERVICE_ACCOUNT" --project="$project" --format='value(email)' --quiet >/dev/null
gcloud artifacts docker images describe "$TV_IMAGE" --project="$project" --format='value(image_summary.digest)' --quiet >/dev/null
for entry in "ADMINERVA_CLASS_TV_PROXY_TOKEN:$TV_PROXY_VERSION" "ADMINERVA_TV_SOURCE_HMAC_KEY:$TV_SOURCE_VERSION" "ADMINERVA_TV_SESSION_KEY:$TV_SESSION_VERSION"; do
  state="$(gcloud secrets versions describe "${entry#*:}" --secret="${entry%%:*}" --project="$project" --format='value(state)' --quiet)"
  [[ "$state" == ENABLED ]] || { echo "A selected secret version is unavailable"; exit 1; }
done
echo "Resource metadata checks passed. IAM, image provenance and LB perimeter require operator review."
[[ "$mode" == deploy-disabled ]] || exit 0
echo "Creates a new Cloud Run service with internal ingress, no default URL, no public invoker and TV disabled."
echo "This may incur cloud charges; it does not enable access or set up the public load balancer."
read -r -p "Type DEPLOY-DISABLED to continue: " confirmation
[[ "$confirmation" == DEPLOY-DISABLED ]] || exit 1
gcloud run deploy "$service" --project="$project" --region="$region" \
  --image="$TV_IMAGE" --service-account="$TV_SERVICE_ACCOUNT" \
  --ingress=internal --no-default-url --no-allow-unauthenticated --invoker-iam-check \
  --port=8080 --cpu=1 --memory=256Mi --min-instances=0 --max-instances=2 \
  --concurrency=8 --timeout=15s \
  --set-env-vars="ADMINERVA_TV_GATEWAY_ENABLED=false,ADMINERVA_TV_CRITICAL_UPDATE=false,ADMINERVA_TV_GATEWAY_ORIGIN=$TV_ORIGIN,ADMINERVA_TV_DISPLAY_UPSTREAM=$TV_UPSTREAM" \
  --set-secrets="ADMINERVA_CLASS_TV_PROXY_TOKEN=ADMINERVA_CLASS_TV_PROXY_TOKEN:$TV_PROXY_VERSION,ADMINERVA_TV_SOURCE_HMAC_KEY=ADMINERVA_TV_SOURCE_HMAC_KEY:$TV_SOURCE_VERSION,ADMINERVA_TV_SESSION_KEY=ADMINERVA_TV_SESSION_KEY:$TV_SESSION_VERSION" \
  --quiet
echo "Disabled service deployment requested. Verify revision readiness and denied access before any edge setup."

#!/usr/bin/env bash
# Preserve the established gateway-only service binding after a Firebase deploy.
# Never change project-wide IAM, make the backend public, or grant other roles.
set -euo pipefail
if [[ $# -ne 2 || ! "$1" =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ || ! "$2" =~ ^[a-z]+-[a-z0-9]+[0-9]$ ]]; then
  echo "Usage: bash ensure-private-invoker.sh PROJECT REGION" >&2
  exit 2
fi
project="$1"
region="$2"
gateway=adminerva-tv-gateway
backend=schoolclasstvdisplay
identity="$gateway@$project.iam.gserviceaccount.com"
member="serviceAccount:$identity"
actual="$(gcloud run services describe "$gateway" --project="$project" --region="$region" --format='value(spec.template.spec.serviceAccountName)' --quiet)"
if [[ "$actual" != "$identity" ]]; then
  echo "Gateway identity differs from reviewed deployment; refusing IAM changes." >&2
  exit 1
fi
gcloud run services describe "$backend" --project="$project" --region="$region" --format=json --quiet |
  python3 -c 'import json,sys
d=json.load(sys.stdin)
if str(d.get("metadata",{}).get("annotations",{}).get("run.googleapis.com/invoker-iam-disabled","false")).lower() != "false":
    sys.exit("Backend invoker IAM check disabled; manual review required.")'
policy_state() {
  gcloud run services get-iam-policy "$backend" --project="$project" --region="$region" --format=json --quiet |
    python3 -c 'import json,sys
p=json.load(sys.stdin); member=sys.argv[1]; bindings=p.get("bindings",[])
if any(set(b.get("members",[])) & {"allUsers","allAuthenticatedUsers"} for b in bindings):
    sys.exit("Public service-level IAM binding detected; manual review required.")
print("present" if any(b.get("role")=="roles/run.invoker" and not b.get("condition") and member in b.get("members",[]) for b in bindings) else "missing")' "$member"
}
state="$(policy_state)"
if [[ "$state" == missing ]]; then
  gcloud run services add-iam-policy-binding "$backend" --project="$project" --region="$region" \
    --member="$member" --role=roles/run.invoker --condition=None --quiet >/dev/null
fi
[[ "$(policy_state)" == present ]] || { echo "Private gateway invoker not verified." >&2; exit 1; }
echo "Verified dedicated gateway service-level invoker binding (no public service-level bindings)."

#!/usr/bin/env bash
# Operator-owned direct APK key; never use the Play upload key.
set -euo pipefail
set +x
umask 077
repo=Adminerva-Org/Adminerva
environment=android-school-pilot
alias=adminerva-direct-apk
mode="${1:-}"
[[ $# -le 1 && ( -z "$mode" || "$mode" == --configure-github ) ]] || { echo "Usage: bash $0 [--configure-github]" >&2; exit 2; }
for tool in keytool openssl; do command -v "$tool" >/dev/null || { echo "Missing $tool" >&2; exit 1; }; done
dir="$HOME/.local/share/adminerva-direct-apk-signing"
[[ ! -L "$dir" ]] || { echo "Refusing symlink key directory" >&2; exit 1; }
mkdir -p "$dir"
chmod 700 "$dir"
key="$dir/publisher.p12"
[[ ! -L "$key" ]] || { echo "Refusing symlink keystore" >&2; exit 1; }
if [[ -e "$key" && ! -f "$key" ]]; then echo "Invalid keystore path" >&2; exit 1; fi
if [[ "$mode" == --configure-github ]]; then
  command -v gh >/dev/null || { echo "Install and authenticate GitHub CLI first" >&2; exit 1; }
  policy="$(gh api "repos/$repo/environments/$environment" --jq '.deployment_branch_policy.custom_branch_policies // false')"
  [[ "$policy" == true ]] || { echo "Create a protected environment with a custom main-only branch policy first." >&2; exit 1; }
  branches="$(gh api "repos/$repo/environments/$environment/deployment-branch-policies" --paginate --jq '.branch_policies[] | [.name, .type] | @tsv')"
  [[ "$branches" == $'main\tbranch' ]] || { echo "Expected exactly one main branch policy." >&2; exit 1; }
  existing="$(gh secret list --repo "$repo" --env "$environment" --json name --jq '.[].name')"
  if grep -Eq '^ANDROID_PILOT_(CERT_SHA256|KEYSTORE_BASE64|KEYSTORE_PASSWORD|KEY_ALIAS|KEY_PASSWORD)$' <<< "$existing"; then
    echo "Signing secrets already exist (possibly partial). Refusing to overwrite. Reconcile them privately with the original key." >&2
    exit 1
  fi
fi
[[ -t 0 ]] || { echo "Run interactively on your own trusted machine." >&2; exit 1; }
read -r -s -p "Keystore password (at least 16 characters): " ANDROID_KEY_PASSWORD
printf '\n'
[[ ${#ANDROID_KEY_PASSWORD} -ge 16 ]] || { echo "Password too short" >&2; exit 1; }
export ANDROID_KEY_PASSWORD
tmp="$(mktemp -d "$dir/.setup.XXXXXX")"
trap 'rm -rf "$tmp"; unset ANDROID_KEY_PASSWORD confirm' EXIT
if [[ ! -e "$key" ]]; then
  read -r -s -p "Confirm password: " confirm
  printf '\n'
  [[ "$confirm" == "$ANDROID_KEY_PASSWORD" ]] || { echo "Passwords do not match" >&2; exit 1; }
  unset confirm
  keytool -genkeypair -keystore "$tmp/publisher.p12" -storetype PKCS12 \
    -storepass:env ANDROID_KEY_PASSWORD -keypass:env ANDROID_KEY_PASSWORD \
    -alias "$alias" -keyalg RSA -keysize 3072 -sigalg SHA256withRSA \
    -validity 10000 -dname "CN=Adminerva Direct APK Publisher"
  # Atomic, no overwrite, even if another invocation created the file.
  ln "$tmp/publisher.p12" "$key"
  chmod 600 "$key"
else
  echo "Using existing keystore; no rotation."
fi
keytool -exportcert -keystore "$key" -storetype PKCS12 -storepass:env ANDROID_KEY_PASSWORD \
  -alias "$alias" -file "$tmp/certificate.der"
fingerprint="$(openssl dgst -sha256 -r "$tmp/certificate.der" | awk '{print $1}')"
[[ "$fingerprint" =~ ^[a-f0-9]{64}$ ]] || { echo "Invalid certificate fingerprint" >&2; exit 1; }
printf 'Keystore: %s\nPublic certificate SHA-256: %s\n' "$key" "$fingerprint"
if [[ "$mode" == --configure-github ]]; then
  # Standard input only; no password or encoded keystore in arguments or logs.
  set_secret() { gh secret set "$1" --repo "$repo" --env "$environment" >/dev/null; }
  openssl base64 -A -in "$key" | set_secret ANDROID_PILOT_KEYSTORE_BASE64
  printf '%s' "$ANDROID_KEY_PASSWORD" | set_secret ANDROID_PILOT_KEYSTORE_PASSWORD
  printf '%s' "$alias" | set_secret ANDROID_PILOT_KEY_ALIAS
  printf '%s' "$ANDROID_KEY_PASSWORD" | set_secret ANDROID_PILOT_KEY_PASSWORD
  printf '%s' "$fingerprint" | set_secret ANDROID_PILOT_CERT_SHA256
  echo "Configured five signing secrets. Review environment protection before dispatch."
fi
echo "Back up the encrypted keystore offline and keep the password in a separate password manager. Never commit or share either."

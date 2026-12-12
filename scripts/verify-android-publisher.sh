#!/usr/bin/env bash
# Fail closed on an independently configured SHA-256 publisher digest.
set -euo pipefail
[[ $# == 3 && -f "$2" ]] || exit 2
mode="$1" input="$2"
normalize(){ tr -d ':[:space:]' | tr '[:upper:]' '[:lower:]'; }
expected="$(printf '%s' "$3" | normalize)"
[[ "$expected" =~ ^[a-f0-9]{64}$ ]] || { echo "Invalid configured publisher fingerprint" >&2; exit 1; }
case "$mode" in
 digest) actual="$(normalize < "$input")";;
 report)
  count="$(grep -Ec '^[[:space:]]*Signer #[0-9]+ certificate SHA-256 digest:' "$input" || true)"
  [[ "$count" == 1 ]] || { echo "Expected exactly one APK signer" >&2; exit 1; }
  actual="$(sed -nE 's/^[[:space:]]*Signer #1 certificate SHA-256 digest:[[:space:]]*//p' "$input" | normalize)";;
 *) exit 2;;
esac
[[ "$actual" =~ ^[a-f0-9]{64}$ && "$actual" == "$expected" ]] || { echo "Android publisher fingerprint mismatch: verify original keystore and configured digest; do not rotate or bypass signing" >&2; exit 1; }
printf '%s\n' "$actual"

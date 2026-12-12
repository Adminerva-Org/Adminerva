#!/usr/bin/env bash
# Verify the PKCS12 certificate fingerprint before signing. The signed APK
# itself is verified structurally by VerifyAndroidApk.java, not CLI text.
set -euo pipefail
[[ $# == 3 && "$1" == digest && -f "$2" ]] || exit 2
normalize(){ tr -d ':[:space:]' | tr '[:upper:]' '[:lower:]'; }
expected="$(printf '%s' "$3" | normalize)"
[[ "$expected" =~ ^[a-f0-9]{64}$ ]] || { echo "Invalid configured publisher fingerprint" >&2; exit 1; }
actual="$(normalize < "$2")"
[[ "$actual" =~ ^[a-f0-9]{64}$ && "$actual" == "$expected" ]] || { echo "Android publisher fingerprint mismatch: verify original keystore and configured digest; do not rotate or bypass signing" >&2; exit 1; }
printf '%s\n' "$actual"

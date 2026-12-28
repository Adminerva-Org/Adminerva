#!/usr/bin/env bash
# Disposable synthetic upload keys; never use these for real signing.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
umask 077
mkdir -p payload/base/manifest payload/base/assets
printf fixture > payload/base/manifest/AndroidManifest.xml
printf fixture > payload/base/assets/test.txt
jar cf unsigned.aab -C payload .
for alias in first second; do
  keytool -genkeypair -keystore fixture.p12 -storepass fixturepass -keypass fixturepass -alias "$alias" -dname "CN=Fixture-$alias" -keyalg RSA -validity 1 >/dev/null 2>&1
done
expected="$(keytool -exportcert -alias first -keystore fixture.p12 -storepass fixturepass | sha256sum | cut -d' ' -f1)"
cp unsigned.aab signed.aab
jarsigner -keystore fixture.p12 -storepass fixturepass signed.aab first >/dev/null
java "$root/scripts/VerifyPlayBundle.java" signed.aab "$expected"
reject() {
  if java "$root/scripts/VerifyPlayBundle.java" "$1" "$2" > rejected.log 2>&1; then
    echo "Unexpected acceptance: $1"; exit 1
  fi
  grep -q 'SecurityException' rejected.log
}
reject unsigned.aab "$expected"
reject signed.aab "$(printf '%064d' 0)"
cp signed.aab appended.aab
printf unauthorized > extra.txt
jar uf appended.aab extra.txt
reject appended.aab "$expected"
cp signed.aab multiple.aab
jarsigner -keystore fixture.p12 -storepass fixturepass multiple.aab second >/dev/null
reject multiple.aab "$expected"
echo 'All four negative upload-signature fixtures rejected.'

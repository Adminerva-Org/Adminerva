#!/usr/bin/env bash
# Sign a disposable copy of the actual unsigned release APK; never publish fixture keys/APKs.
set -euo pipefail
[[ $# == 2 && -x "$1" && -f "$2" ]] || exit 2
signer="$1" source="$2"
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
jar="$(dirname "$signer")/lib/apksigner.jar"
align="$(dirname "$signer")/zipalign"
[[ -f "$jar" && -x "$align" ]]
umask 077
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
# Deliberately separate environment variable from protected signing workflow secrets.
export FIXTURE_KEY_PASSWORD="$(openssl rand -hex 24)"
for key in one two; do
  keytool -genkeypair -storetype PKCS12 -keystore "$tmp/$key.p12" -storepass:env FIXTURE_KEY_PASSWORD -keypass:env FIXTURE_KEY_PASSWORD -alias "$key" -keyalg RSA -keysize 2048 -validity 2 -dname "CN=Disposable Android fixture" >/dev/null 2>&1
  keytool -exportcert -storetype PKCS12 -keystore "$tmp/$key.p12" -storepass:env FIXTURE_KEY_PASSWORD -alias "$key" -file "$tmp/$key.der" >/dev/null 2>&1
done
expected="$(openssl dgst -sha256 -r "$tmp/one.der" | awk '{print $1}')"
other="$(openssl dgst -sha256 -r "$tmp/two.der" | awk '{print $1}')"
"$align" -p -f 4 "$source" "$tmp/aligned.apk"
"$signer" sign --ks "$tmp/one.p12" --ks-type PKCS12 --ks-key-alias one --ks-pass env:FIXTURE_KEY_PASSWORD --key-pass env:FIXTURE_KEY_PASSWORD --out "$tmp/signed.apk" "$tmp/aligned.apk"
verify(){ java --class-path "$jar" "$repo/scripts/VerifyAndroidApk.java" "$1" "$2"; }
[[ "$(verify "$tmp/signed.apk" "$expected")" == "$expected" ]]
if verify "$tmp/signed.apk" "$other" >/dev/null 2>&1; then echo "Wrong publisher accepted"; exit 1; fi
if verify "$tmp/aligned.apk" "$expected" >/dev/null 2>&1; then echo "Unsigned APK accepted"; exit 1; fi
# Multiple signers are possible with v2, deliberately disable v3 for this negative fixture.
"$signer" sign --v3-signing-enabled false --ks "$tmp/one.p12" --ks-type PKCS12 --ks-key-alias one --ks-pass env:FIXTURE_KEY_PASSWORD --key-pass env:FIXTURE_KEY_PASSWORD --next-signer --ks "$tmp/two.p12" --ks-type PKCS12 --ks-key-alias two --ks-pass env:FIXTURE_KEY_PASSWORD --key-pass env:FIXTURE_KEY_PASSWORD --out "$tmp/multiple.apk" "$tmp/aligned.apk"
if verify "$tmp/multiple.apk" "$expected" >/dev/null 2>&1; then echo "Multiple APK signers accepted"; exit 1; fi
echo "Real APK signature fixtures passed: trusted signer accepted; wrong, unsigned and multiple signers rejected."

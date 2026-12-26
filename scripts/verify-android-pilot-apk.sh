#!/usr/bin/env bash
# Inspect the actual APK, not just its Gradle configuration.
set -euo pipefail
[[ $# == 4 || $# == 5 ]] || { echo "Usage: verify-android-pilot-apk.sh AAPT APK VERSION true|false [PACKAGE]" >&2; exit 2; }
aapt="$1" apk="$2" version="$3" updates="$4" package="${5:-io.adminerva.mobile.schoolpilot}"
[[ "$package" == io.adminerva.mobile.schoolpilot || "$package" == io.adminerva.mobile ]] || { echo "Unexpected Android package"; exit 1; }
[[ "$package" != io.adminerva.mobile || "$updates" == false ]] || { echo "Production updater is not released"; exit 1; }
[[ -x "$aapt" && -f "$apk" && "$version" =~ ^(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]?)\.(0|[1-9][0-9]?)$ && ( "$updates" == true || "$updates" == false ) ]] || { echo "Invalid APK verification input" >&2; exit 1; }
IFS=. read -r major minor patch <<< "$version"
code=$((major*10000+minor*100+patch))
(( code > 0 )) || exit 1
badging="$("$aapt" dump badging "$apk")"
grep -Fq "package: name='$package' versionCode='$code' versionName='$version'" <<< "$badging" || { echo "Unexpected package identity or version" >&2; exit 1; }
if grep -q '^application-debuggable' <<< "$badging"; then echo "Debuggable APK rejected" >&2; exit 1; fi
permissions="$("$aapt" dump permissions "$apk")"
grep -Fq "android.permission.INTERNET" <<< "$permissions" || { echo "APK internet permission missing"; exit 1; }
if [[ "$updates" == false ]] && grep -Fq 'android.permission.REQUEST_INSTALL_PACKAGES' <<< "$permissions"; then
  echo "Initial-install APK must not request package installation permission" >&2; exit 1
fi
echo "Verified Android school release package $version ($code); updater requested: $updates"

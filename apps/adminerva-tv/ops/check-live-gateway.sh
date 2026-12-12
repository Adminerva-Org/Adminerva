#!/usr/bin/env bash
# Read-only post-deployment smoke check. No school identifiers, PINs or cookies.
# Passing is not a substitute for paired-device and infrastructure acceptance.
set -euo pipefail
set +x
origin="${1:-}"
if [[ ! "$origin" =~ ^https://[a-z0-9][a-z0-9.-]+\.[a-z]{2,}$ ]]; then
  echo "Usage: bash check-live-gateway.sh https://<approved-tv-host>" >&2
  exit 2
fi
command -v curl >/dev/null
command -v python3 >/dev/null
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
request() {
  local expected="$1" label="$2" path="$3"
  shift 3
  local code
  code="$(curl -q --silent --show-error --proto '=https' --max-time 15 \
    --dump-header "$tmp/headers" --output "$tmp/body" --write-out '%{http_code}' \
    "$@" "$origin$path")"
  if [[ "$code" != "$expected" ]]; then
    echo "FAIL: $label (expected $expected, received $code)" >&2
    exit 1
  fi
  python3 - "$tmp/headers" <<'PY'
import sys
headers = open(sys.argv[1], encoding="iso-8859-1").read().lower().splitlines()
if not any(line.startswith("cache-control:") and "no-store" in line.split(":", 1)[1] for line in headers):
    raise SystemExit("FAIL: missing no-store cache policy")
PY
  echo "PASS: $label"
}
request 200 "Dedicated gateway shell" /
python3 - "$tmp/headers" "$origin" "$tmp/body" <<'PY'
import re, sys
headers = open(sys.argv[1], encoding="iso-8859-1").read().splitlines()
def values(key):
    return [line.split(":", 1)[1].strip() for line in headers if line.lower().startswith(key + ":")]
if values("x-adminerva-tv-origin") != [sys.argv[2]]:
    raise SystemExit("FAIL: wrong gateway identity")
versions = values("x-adminerva-tv-release")
if len(versions) != 1 or not re.fullmatch("[0-9a-f]{64}", versions[0]):
    raise SystemExit("FAIL: missing release fingerprint")
if ('name="adminerva-tv-release" content="' + versions[0] + '"') not in open(sys.argv[3], encoding="utf-8").read():
    raise SystemExit("FAIL: shell release fingerprint mismatch")
print("PASS: dedicated origin and shell release identity")
# A matching fingerprint alone can describe an older, internally consistent
# gateway revision. Verify the current code-only setup contract as well.
from html.parser import HTMLParser
class PairForm(HTMLParser):
    def __init__(self):
        super().__init__()
        self.in_pair = False
        self.forms = 0
        self.inputs = []
    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "form" and attrs.get("id") == "pair":
            self.in_pair = True
            self.forms += 1
        elif self.in_pair and tag == "input":
            self.inputs.append(attrs)
    def handle_endtag(self, tag):
        if tag == "form":
            self.in_pair = False
form = PairForm()
form.feed(open(sys.argv[3], encoding="utf-8").read())
if form.forms != 1 or len(form.inputs) != 1 or any(
    form.inputs[0].get(k) != v for k, v in {
        "id": "pin", "type": "password", "inputmode": "text",
        "maxlength": "14", "autocomplete": "off", "autocapitalize": "characters"
    }.items()
):
    raise SystemExit("FAIL: gateway does not serve the single classroom access code form; verify the deployed image")
print("PASS: single classroom access code setup")
PY
request 200 "Independent TV manifest" /tv.webmanifest
python3 - "$tmp/body" <<'PY'
import json, sys
with open(sys.argv[1], encoding="utf-8") as f:
    manifest = json.load(f)
if any(manifest.get(k) != v for k, v in {"id": "/adminerva-classroom-tv", "name": "Adminerva TV", "start_url": "/", "scope": "/"}.items()):
    raise SystemExit("FAIL: independent manifest identity")
print("PASS: TV manifest identity")
PY
request 405 "Feed rejects GET" /api/class-tv/feed
request 400 "Feed rejects foreign origin" /api/class-tv/feed \
  -H 'Origin: https://invalid.example' -H 'Content-Type: application/json' --data '{}'
request 403 "Feed rejects unpaired device" /api/class-tv/feed \
  -H "Origin: $origin" -H 'Content-Type: application/json' --data '{}'
# Same-origin malformed pairing reaches the private backend and must return 400.
# Unlike a feed without a cookie, this proves the gateway can invoke upstream.
request 400 "Private backend invocation and validation" /api/class-tv/pair \
  -H "Origin: $origin" -H 'Content-Type: application/json' --data '{}'
request 404 "Gateway rejects unknown route" /tv-smoke-unknown
echo "Public smoke checks passed. Paired access, IAM, private upstream denial, selected transport and rate limits and actual classroom acceptance remain separate gates."

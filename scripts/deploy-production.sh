#!/usr/bin/env bash
# Deploy Open Birth Chart to openbirthchart.com: wrangler.jsonc `env.production`, Worker `open-birth-chart`.
# Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the environment.
#
#   scripts/deploy-production.sh --dry-run   build, checks and a bundle; no credentials, nothing sent
#   scripts/deploy-production.sh             the real thing
#
# It stops before touching Cloudflare while anything is still missing: a real database or key store id, a
# secret, or Email Sending on openbirthchart.com. Secret values are never printed. It does not touch
# staging or the AI gateway: production uses the keys the gateway already knows.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
SECRETS_DIR="${SECRETS_DIR:-$HOME/.config/open-birth-chart}"
STAGING_SECRETS_DIR="${STAGING_SECRETS_DIR:-$HOME/.config/natal-staging}"
SITE_URL="https://openbirthchart.com"
SITE_HOST="openbirthchart.com"

# secret in the Worker → file in $SECRETS_DIR (the same names as staging)
SECRETS=(
  "AI_GATEWAY_KEY_ANON:APP_KEY_OBC_ANON"
  "AI_GATEWAY_KEY:APP_KEY_OBC"
  "AI_GATEWAY_KEY_DEEP:APP_KEY_OBC_DEEP"
  "BETTER_AUTH_SECRET:BETTER_AUTH_SECRET"
  "DIGEST_TOKEN_SECRET:DIGEST_TOKEN_SECRET"
)

export CI=true
export WRANGLER_SEND_METRICS=false

stop() { echo "STOP: $1" >&2; exit 2; }

echo "=== 1. Configuration ==="
if grep -nE 'REPLACE_WITH|PLACEHOLDER' wrangler.jsonc; then stop "wrangler.jsonc still has placeholder values (above)."; fi
node scripts/ohd-drift.mjs || stop "the configuration check failed."

if [[ "${1:-}" == "--dry-run" ]]; then
  unset CLOUDFLARE_API_TOKEN || true
  npm run build
  npx wrangler deploy --env production --dry-run
  echo "=== Dry run OK. Nothing was sent. ==="
  exit 0
fi
[[ $# -eq 0 ]] || stop "unknown option $1"

echo "=== 2. Credentials, secrets and email ==="
[[ -n "${CLOUDFLARE_API_TOKEN:-}" && -n "${CLOUDFLARE_ACCOUNT_ID:-}" ]] || stop "CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID must be set in the environment."
# Without its spaces and line ends: the upload trims them, so a blank file would deploy as an empty secret.
bare() { tr -d '[:space:]' < "$1"; }
for pair in "${SECRETS[@]}"; do
  file="$SECRETS_DIR/${pair#*:}"
  [[ -f "$file" && -n "$(bare "$file")" ]] || stop "missing secret file $file (or it is blank)"
  if grep -qiE 'REPLACE|PLACEHOLDER|CHANGEME' "$file"; then stop "$file still holds a placeholder"; fi
done
same() { [[ -s "$1" && -s "$2" ]] && cmp -s <(bare "$1") <(bare "$2"); }
for name in BETTER_AUTH_SECRET DIGEST_TOKEN_SECRET; do
  [[ "$(bare "$SECRETS_DIR/$name" | wc -c)" -ge 32 ]] || stop "$SECRETS_DIR/$name must be at least 32 characters"
  if same "$SECRETS_DIR/$name" "$STAGING_SECRETS_DIR/$name"; then
    stop "$name is staging's own. Production needs a new one, or a staging session would be valid here."
  fi
done
if same "$SECRETS_DIR/BETTER_AUTH_SECRET" "$SECRETS_DIR/DIGEST_TOKEN_SECRET"; then stop "BETTER_AUTH_SECRET and DIGEST_TOKEN_SECRET must differ."; fi

sending="$(npx wrangler email sending settings "$SITE_HOST" 2>&1)" || { echo "$sending" >&2; stop "Email Sending is not set up for $SITE_HOST (npx wrangler email sending enable $SITE_HOST)."; }
grep -qiE 'enabled:?[[:space:]]+(true|yes)' <<<"$sending" || { echo "$sending" >&2; stop "Email Sending is not enabled for $SITE_HOST."; }
echo "  secrets present, email sending on"

echo "=== 3. Build and test ==="
npm run build
npm test

echo "=== 4. Database migrations (every file in migrations/) ==="
npx wrangler d1 migrations apply DB --env production --remote

echo "=== 5. Deploy, with the secrets in the same version ==="
secrets_file="$(mktemp)"
trap 'rm -f "$secrets_file"' EXIT
chmod 600 "$secrets_file"
node -e '
  const fs = require("fs");
  const [out, dir, ...pairs] = process.argv.slice(1);
  const secrets = Object.fromEntries(pairs.map((p) => p.split(":")).map(([name, file]) => [name, fs.readFileSync(`${dir}/${file}`, "utf8").trim()]));
  fs.writeFileSync(out, JSON.stringify(secrets));
' "$secrets_file" "$SECRETS_DIR" "${SECRETS[@]}"
npx wrangler deploy --env production --secrets-file "$secrets_file"
rm -f "$secrets_file"

echo "=== 6. Check the live site ==="
healthy=0
for i in $(seq 1 36); do
  body="$(curl -fsS "$SITE_URL/api/health" 2>/dev/null || true)"
  if grep -q '"service":"open-birth-chart"' <<<"$body" && grep -q '"db":"ok"' <<<"$body"; then healthy=1; echo "  $body"; break; fi
  echo "  waiting for $SITE_HOST ($i/36)"
  sleep 5
done
[[ "$healthy" -eq 1 ]] || { echo "ERROR: $SITE_URL/api/health did not become healthy" >&2; exit 1; }

failed=0
check() { if [[ "$2" == "$3" ]]; then echo "  ok    $1"; else echo "  WRONG $1: got \"$2\", expected \"$3\"" >&2; failed=1; fi; }
check "health says production" "$(grep -c '"staging":false' <<<"$body")" 1
check "www goes to the bare address" "$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' "https://www.$SITE_HOST/connect?a=1")" "301 $SITE_URL/connect?a=1"
check "search engines are allowed" "$(curl -fsS "$SITE_URL/robots.txt" | grep -c '^Allow: /$')" 1
check "no noindex on the home page" "$(curl -sSI "$SITE_URL/" | grep -ci '^x-robots-tag' || true)" 0
check "AI connections use this address" "$(curl -fsS "$SITE_URL/.well-known/oauth-protected-resource/mcp" | grep -c "\"resource\":\"$SITE_URL/mcp\"")" 1
check "a reference page opens in a browser" "$(curl -fsS -H 'Sec-Fetch-Mode: navigate' "$SITE_URL/gate/34" | grep -c 'rel="canonical"')" 1
[[ "$failed" -eq 0 ]] || { echo "ERROR: the site is up but a check failed (above)" >&2; exit 1; }
echo "=== Production is live at $SITE_URL ==="
echo "Next, by hand: sign in with a real inbox, connect a real Claude account, ask \"What is active for me this week?\""

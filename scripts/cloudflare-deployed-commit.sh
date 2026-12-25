#!/usr/bin/env bash
set -euo pipefail

worker="$1"
endpoint="https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/scripts/$worker"
deployment="$(mktemp)"
trap 'rm -f "$deployment"' EXIT
last_attempt=4
http_status=""
versions=""
deployed=""
comparison=""

retry_read() {
  local attempt
  for ((attempt = 1; attempt <= last_attempt; attempt += 1)); do
    if "$@"; then return 0; fi
    echo "$1 failed for $worker, attempt $attempt of $last_attempt." >&2
    if ((attempt < last_attempt)); then sleep $((attempt * 3)); fi
  done
  return 1
}

cloudflare_get() {
  curl --silent --show-error --max-time 30 -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" "$@"
}

read_deployment() {
  http_status="$(cloudflare_get --output "$deployment" --write-out '%{http_code}' "$endpoint/deployments")" || return 1
  if [[ "$http_status" == 404 && "$worker" != openbot-auth-api ]]; then return 0; fi
  if [[ "$http_status" != 200 ]]; then
    echo "Could not read the $worker deployment. HTTP $http_status." >&2
    return 1
  fi
  versions="$(jq -er '.result.deployments[0].versions[].version_id' "$deployment")" || return 1
  [[ -n "$versions" ]]
}

read_deployed_commit() {
  local body
  body="$(cloudflare_get --fail "$endpoint/versions/$1")" || return 1
  jq -e '.result | type == "object"' <<<"$body" >/dev/null || return 1
  deployed="$(jq -r '.result.annotations["workers/message"] // ""' <<<"$body")"
}

read_comparison() {
  comparison="$(gh api "repos/$GITHUB_REPOSITORY/compare/$GITHUB_SHA...$1?per_page=1" --jq .status)" || return 1
  [[ "$comparison" =~ ^(ahead|behind|diverged|identical)$ ]]
}

retry_read read_deployment
if [[ "$http_status" == 404 ]]; then
  exit 0
fi
previous=""
for version in $versions; do
  retry_read read_deployed_commit "$version"
  if [[ "$deployed" =~ ^[0-9a-f]{40}$ ]]; then
    if [[ "$deployed" != "$GITHUB_SHA" ]]; then
      retry_read read_comparison "$deployed"
      if [[ "$comparison" == ahead ]]; then
        echo skip
        exit 0
      fi
    fi
    previous="$deployed"
  fi
done
if [[ "$versions" != *$'\n'* ]]; then
  echo "$previous"
fi

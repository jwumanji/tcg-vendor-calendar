#!/usr/bin/env bash
set -Eeuo pipefail

# Vite emits root-relative, double-quoted URLs for the planner's entry files.
assets() {
  grep -Eo '(src|href)="/[^"]+"' "$1" | cut -d '"' -f 2 | sort -u
}
build_id() {
  sed -n 's/.*<meta name="planner-build-id" content="\([^"]*\)".*/\1/p' "$1"
}
expected=$(assets dist/index.html) || { echo 'ERROR: no built assets in dist/index.html' >&2; exit 1; }
identity=$(build_id dist/index.html)
[[ -n "$identity" ]] || { echo 'ERROR: no build identity in dist/index.html' >&2; exit 1; }
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
vercel_protected() {
  local code="$1"
  if [[ "$code" =~ ^(30[12378]|401|403)$ ]] &&
     grep -Eqi '^location:[[:blank:]]*https://(www\.)?vercel\.com/(sso-api|sso|login)/?([?#]|[[:space:]]*$)' "$scratch/headers"; then
    return 0
  fi
  # Vercel can send a 401 challenge without a Location header.
  [[ "$code" == 401 ]] && {
    grep -Eqi '^x-vercel-error:[[:blank:]]*UNAUTHORIZED[[:space:]]*$' "$scratch/headers" ||
      { grep -Fq '<title>Authentication Required</title>' "$scratch/body" &&
        grep -Fq 'https://vercel.com/sso-api?' "$scratch/body"; }
  }
}
fetch() {
  local url="$1" code rc
  if code=$(curl -q -sS --max-time 25 -o "$scratch/body" -D "$scratch/headers" -w '%{http_code}' "$url"); then
    [[ "$code" == 200 ]] && return 0
    if [[ "${2:-}" == immutable ]] && vercel_protected "$code"; then
      echo "$url (HTTP $code, Vercel sign-in): protected, skipped"
      return 3
    fi
    echo "Smoke check failed: $url (HTTP $code)" >&2
  else
    rc=$?
    echo "Smoke check failed: $url (curl exit $rc)" >&2
  fi
  return 1
}
check_document() {
  fetch "$@" || return $?
  if ! grep -Eqi '^x-robots-tag:[[:blank:]]*(.*[,[:blank:]])?noindex([,[:space:]]|$)' "$scratch/headers" ||
     [[ "$(build_id "$scratch/body")" != "$identity" || "$(assets "$scratch/body")" != "$expected" ]]; then
    echo "Smoke check failed: $1 (expected current build and noindex)" >&2
    return 1
  fi
}
check_assets() {
  local asset mime
  while IFS= read -r asset; do
    fetch "$1$asset" "${2:-}" || return $?
    if ! cmp -s -- "$scratch/body" "dist$asset"; then
      echo "Smoke check failed: $asset differs from dist" >&2
      return 1
    fi
    case "$asset" in
      *.js) mime='(text|application)/(javascript|ecmascript)' ;;
      *.css) mime='text/css' ;;
      *) continue ;;
    esac
    if ! grep -Eqi "^content-type:[[:blank:]]*$mime([[:space:]]*;.*|[[:space:]]*)$" "$scratch/headers"; then
      echo "Smoke check failed: unexpected content type for $asset" >&2
      return 1
    fi
  done <<< "$expected"
}
check_calendar_api() {
  local base="$1" kind="$2" method path response request
  for request in "GET /api/calendar/sync" "PUT /api/calendar/sync" "GET /api/calendar/feed.ics"; do
    read -r method path <<< "$request"
    if ! response=$(curl -q -sS --max-time 25 -X "$method" -o "$scratch/body" -D "$scratch/headers" -w '%{http_code}' "$base$path"); then
      echo "Smoke check failed: $method $base$path (curl failed)" >&2
      return 1
    fi
    if [[ "$kind" == immutable ]] && vercel_protected "$response"; then
      echo "$base$path (HTTP $response, Vercel sign-in): protected, skipped"
      return 3
    fi
    if [[ "$response" != 401 ]] ||
      ! grep -Eqi '^content-type:[[:blank:]]*application/json([;[:space:]]|$)' "$scratch/headers" ||
      ! grep -Eqi '^www-authenticate:[[:blank:]]*Bearer[[:space:]]*$' "$scratch/headers"; then
      echo "Smoke check failed: $method $base$path (expected 401 Bearer JSON, received HTTP $response)" >&2
      return 1
    fi
  done
}
verify_site() {
  local base="$1" kind="${2:-}" attempt
  for attempt in 1 2 3 4; do
    if check_document "$base/" "$kind" &&
       check_document "$base/some/deep/link" "$kind" &&
       check_assets "$base" "$kind" &&
       check_calendar_api "$base" "$kind"; then
      echo "Smoke checks passed on $base (current build, entry assets, root + deep link, noindex, and calendar API auth)."
      return 0
    elif (( $? == 3 )); then
      return 0
    fi
    if (( attempt < 4 )); then sleep 5; fi
  done
  echo "ERROR: $base did not serve the tested build" >&2
  return 1
}
# deploy.sh supplies the immutable URL before the usual alias and custom domain.
if (( $# == 3 )); then
  if [[ "$1" != "$2" && "$1" != "$3" ]]; then
    if [[ "$1" =~ ^https://[a-zA-Z0-9-]+\.vercel\.app$ ]]; then
      verify_site "$1" immutable
    else
      verify_site "$1"
    fi
  fi
  shift
fi
verify_site "$1"
if [[ "$2" != "$1" ]]; then
  verify_site "$2"
fi

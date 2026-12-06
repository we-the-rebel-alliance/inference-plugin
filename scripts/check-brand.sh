#!/usr/bin/env bash
# The repository's brand guard: no file in this tree names another product.
#
# The plugin is host-neutral, so its own text names no product brand. This check reads every tracked file and every
# file not yet added, and fails on one occurrence in a path or a text file. The names are assembled from fragments, so
# this file holds no banned name itself and passes the check it runs.
#
#   scripts/check-brand.sh              check the tree
#   scripts/check-brand.sh --self-test  prove the check fails on a planted name and passes a clean tree
#
# The generated and vendored trees are not the plugin's own text: `dist/` is built from the sources, `site/` is the
# built docs, `node_modules/` is the dev toolchain, and the lockfile is the toolchain's own record. The contract's
# default brand constant in `dist/` leaves when the contract stops exporting it; that wait is recorded in the pull
# request, not hidden here.

set -Eeuo pipefail

repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
plant=""
# Assembled from fragments, as the metal brand guard does, so this file carries no banned name itself.
v1="jel""ly"
tq="to""qan"
rn="ru""ne"
# The first two names are banned wherever they appear, so a concatenated or underscored name fails. The third is banned
# at a word edge, where an edge is start or end of line, or any byte that is not a letter or a digit, so `prune` and its
# relatives pass while the name itself and its plural fail.
banned="${v1}|${tq}|(^|[^[:alnum:]])${rn}s?([^[:alnum:]]|$)"

files() {
  git -C "$repo_root" ls-files -z --cached --others --exclude-standard
}

# A generated or vendored path is not the plugin's own text.
skipped() {
  case "$1" in
    dist/*|node_modules/*|site/*|release/*|coverage/*|.venv/*|package-lock.json) return 0 ;;
    *) return 1 ;;
  esac
}

# Prints every path and every line that names a product, and returns 1 when it finds one.
scan() {
  local path found=0
  while IFS= read -r -d '' path; do
    skipped "$path" && continue
    if printf '%s' "$path" | grep -q -i -E -- "$banned"; then
      printf '%s: the path names another product\n' "$path" >&2
      found=1
    fi
    if [ -f "$repo_root/$path" ] && grep -I -n -i -E -- "$banned" "$repo_root/$path" >&2; then
      found=1
    fi
  done < <(files)
  return "$found"
}

self_test() {
  local plant_file
  plant=".check-brand-plant.$$"
  if ! scan >/dev/null 2>&1; then
    printf 'check-brand: --self-test needs a clean tree; this tree already fails:\n' >&2
    scan >&2 || true
    return 1
  fi
  plant_file="$repo_root/$plant/name.txt"
  trap '[ -z "$plant" ] || rm -rf -- "$repo_root/$plant"' EXIT
  mkdir -p -- "$repo_root/$plant"
  printf 'a name that must fail: %s\n' "${v1}host" >"$plant_file"
  if scan >/dev/null 2>&1; then
    printf 'check-brand: the planted concatenated name passed the check\n' >&2
    return 1
  fi
  rm -f -- "$plant_file"
  printf 'a name that must fail: %s\n' "${tq}_notes" >"$plant_file"
  if scan >/dev/null 2>&1; then
    printf 'check-brand: the planted underscored name passed the check\n' >&2
    return 1
  fi
  rm -f -- "$plant_file"
  printf 'prune the stale records\n' >"$plant_file"
  if ! scan >/dev/null 2>&1; then
    printf 'check-brand: an ordinary word ending in the same letters failed the check\n' >&2
    return 1
  fi
  printf 'check-brand: --self-test failed on the planted concatenated and underscored names and passed the ordinary word, as it must\n'
}

case "${1:-}" in
  "")
    if scan; then
      printf 'check-brand: ok\n'
    else
      printf '\ncheck-brand: the file(s) above name another product.\n' >&2
      exit 1
    fi
    ;;
  --self-test)
    self_test
    ;;
  -h | --help)
    sed -n '/^# The repository.s brand guard/,/^# request, not hidden here/p' "$0" | sed 's/^# \{0,1\}//'
    ;;
  *)
    printf 'check-brand: unknown argument: %s (see --help)\n' "$1" >&2
    exit 2
    ;;
esac

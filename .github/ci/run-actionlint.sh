#!/usr/bin/env bash
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.
#
# t/1003 (TL p/9#1082): a pinned actionlint over .github/workflows/*.yml|*.yaml, next to check-workflow-yaml.py.
# Why: #5807 was an EMPTY expression marker inside a comment of a run script. PyYAML parses that file fine; GitHub
# refuses it at dispatch ("workflow file issue"). actionlint's expression check reports it (deploy-infra.yml:85,
# [expression] "unexpected end of input while parsing variable access ...").
#
# Modes (run from the repo root):
#   run-actionlint.sh --install      download the pinned release, verify it, extract the binary
#   run-actionlint.sh --self-test    two-armed check of the INSTALLED binary on the fixtures (bad must fail, ok must pass)
#   run-actionlint.sh [FILE ...]     lint FILEs, or every .github/workflows/*.yml|*.yaml
#
# PIN (the workflow passes both through the environment; this script refuses anything else):
#   ACTIONLINT_VERSION   exact release, e.g. 1.7.12 (no 'latest', no install script)
#   ACTIONLINT_SHA256    sha256 of actionlint_<version>_linux_amd64.tar.gz, copied from the release's own
#                        actionlint_<version>_checksums.txt. --install verifies the download against this pin AND
#                        against that checksums file (both must agree), and the extracted binary must report the
#                        pinned version. A failed download, a mismatch or a missing binary FAILS: never a pass.
# Optional (tests): ACTIONLINT_BASE_URL (default the GitHub release URL; a file:// URL works), ACTIONLINT_DIR (where
#   the binary lives; default $RUNNER_TEMP/actionlint-<version>), ACTIONLINT_RETRY_SLEEP (seconds between tries, default 15).
#
# FLAGS, and what they leave out: -no-color -shellcheck= -pyflakes=
#   -shellcheck= and -pyflakes= switch off actionlint's EXTERNAL linters (the shell and Python script checks of `run:`
#   and github-script blocks). What stays on is everything actionlint checks itself: workflow syntax and schema,
#   `${{ }}` expression syntax and types, contexts, needs/ids, action inputs of popular actions, glob and cron syntax.
#   No -ignore pattern and no config file is used, so NOTHING that remains on is suppressed. The shellcheck and
#   pyflakes findings across the existing workflows were NOT counted (neither tool is installed where this was built);
#   they are a separate cleanup, not this gate's job.
set -euo pipefail

FLAGS=(-no-color -shellcheck= -pyflakes=)
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
mode=run
case "${1:-}" in
  --install)   mode=install;   shift ;;
  --self-test) mode=selftest;  shift ;;
esac

die() { echo "::error::run-actionlint: $*" >&2; exit 1; }

version=${ACTIONLINT_VERSION:-}
sha=${ACTIONLINT_SHA256:-}
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "ACTIONLINT_VERSION must be an exact x.y.z release (got '${version}'); no 'latest'."
[[ $sha =~ ^[0-9a-f]{64}$ ]] || die "ACTIONLINT_SHA256 must be a 64-hex sha256 of the linux_amd64 tarball (got '${sha}')."
dir=${ACTIONLINT_DIR:-${RUNNER_TEMP:-/tmp}/actionlint-$version}
bin=$dir/actionlint
tgz_name=actionlint_${version}_linux_amd64.tar.gz
sums_name=actionlint_${version}_checksums.txt
base=${ACTIONLINT_BASE_URL:-https://github.com/rhysd/actionlint/releases/download/v$version}
sleep_s=${ACTIONLINT_RETRY_SLEEP:-15}

fetch() {  # fetch <name> <dest>: three tries, curl fails on an HTTP error
  local name=$1 dest=$2 i
  for i in 1 2 3; do
    if curl -fsSL --max-time 90 -o "$dest" "$base/$name"; then return 0; fi
    echo "::warning::run-actionlint: download of $name failed (attempt $i)" >&2
    [[ $i -lt 3 ]] && sleep "$sleep_s"
  done
  die "could not download $base/$name after 3 attempts, so the pinned actionlint cannot be installed (fail closed)."
}

sha_of() { sha256sum "$1" | cut -d' ' -f1; }

if [[ $mode == install ]]; then
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  fetch "$tgz_name" "$work/$tgz_name"
  fetch "$sums_name" "$work/$sums_name"
  actual=$(sha_of "$work/$tgz_name")
  [[ $actual == "$sha" ]] || die "sha256 of $tgz_name is $actual but the pin is $sha; refusing to install (fail closed)."
  # The release's own checksums file must list exactly this hash for exactly this file.
  grep -Fxq -- "$sha  $tgz_name" "$work/$sums_name" || die "the release's $sums_name does not list '$sha  $tgz_name'; the pin and the release disagree (fail closed)."
  mkdir -p "$dir"
  # cd instead of tar -C: GNU tar reads a "C:\..." directory (a Windows path in ACTIONLINT_DIR) as a remote host.
  ( cd "$dir" && tar -xzf "$work/$tgz_name" actionlint ) || die "could not extract the actionlint binary from $tgz_name."
  chmod +x "$bin"
  reported=$("$bin" -version 2>&1 | head -n1 || true)
  [[ $reported == "$version" ]] || die "the extracted binary reports version '$reported', not the pinned '$version' (fail closed)."
  echo "run-actionlint: installed actionlint $version (sha256 $sha) at $bin"
  exit 0
fi

[[ -x $bin ]] || die "the pinned actionlint is not installed at $bin (run with --install first). A missing binary FAILS."
reported=$("$bin" -version 2>&1 | head -n1 || true)
[[ $reported == "$version" ]] || die "$bin reports version '$reported', not the pinned '$version' (fail closed)."

if [[ $mode == selftest ]]; then
  fx=$HERE/actionlint-fixtures
  [[ -f $fx/ok.yml && -f $fx/bad-empty-marker-in-run-comment.yml ]] || die "the self-test fixtures are missing under $fx."
  "$bin" "${FLAGS[@]}" "$fx/ok.yml" || die "SELF-TEST FAILED: the clean fixture $fx/ok.yml was rejected."
  out=$("$bin" "${FLAGS[@]}" "$fx/bad-empty-marker-in-run-comment.yml" 2>&1) && die "SELF-TEST FAILED: an empty expression marker inside a run-script comment PASSED; the check would not catch the #5807 class."
  grep -q '\[expression\]' <<<"$out" || die "SELF-TEST FAILED: the bad fixture failed, but not with an [expression] finding:
$out"
  echo "run-actionlint: self-test passed (the clean fixture passes; the empty marker in a run-script comment fails with [expression])."
  exit 0
fi

if [[ $# -gt 0 ]]; then
  files=("$@")
else
  shopt -s nullglob
  files=("$PWD"/.github/workflows/*.yml "$PWD"/.github/workflows/*.yaml)
  shopt -u nullglob
fi
[[ ${#files[@]} -gt 0 ]] || die "no workflow files found: a check that looks at nothing must not pass."
rel=()
for f in "${files[@]}"; do rel+=("${f#"$PWD"/}"); done
echo "run-actionlint: actionlint $version ${FLAGS[*]} over ${#rel[@]} workflow file(s)"
"$bin" "${FLAGS[@]}" "${rel[@]}"
echo "run-actionlint: ${#rel[@]} workflow file(s) clean."

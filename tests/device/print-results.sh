#!/usr/bin/env bash
# Prints the results as text: the pictures 480 pixels wide, what was on each screen, and the phone's log.
# To unpack: take the lines between BEGIN and END of the job's log, without their times, | base64 -d | tar xJ
set -euo pipefail
[ -d "$1" ] || exit 0
small="$(mktemp -d)"
cp -r "$1/." "$small"
command -v cwebp >/dev/null || sudo apt-get install -y -qq webp >/dev/null
find "$small" -name '*.png' -exec sh -c 'cwebp -quiet -resize 480 0 -q 60 "$1" -o "${1%.png}.webp" && rm "$1"' _ {} \;
echo "::group::Results as base64"
echo BEGIN
tar -C "$small" -cJ . | base64 -w 4000
echo END
echo "::endgroup::"

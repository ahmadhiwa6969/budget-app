#!/usr/bin/env bash
# Prints the results as text: the pictures at a third of their size, what was on each screen, and the phone's log.
# To unpack: take the lines between BEGIN and END of the job's log, without their times, | base64 -d | tar xJ
set -euo pipefail
small="$(mktemp -d)"
cp -r "$1/." "$small"
if command -v convert >/dev/null; then
  find "$small" -name '*.png' -print0 | while IFS= read -r -d '' f; do convert "$f" -resize 45% -quality 60 "${f%.png}.jpg" && rm "$f"; done
else
  echo "No ImageMagick on this machine: without pictures"
  find "$small" -name '*.png' -delete
fi
echo "::group::Results as base64"
echo BEGIN
tar -C "$small" -cJ . | base64 -w 4000
echo END
echo "::endgroup::"

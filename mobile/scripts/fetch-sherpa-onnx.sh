#!/usr/bin/env bash
# Downloads the pinned sherpa-onnx Android library (AAR) into mobile/android/app/libs and checks its SHA-256.
# CI runs this before Gradle; run it yourself once for a local build. To upgrade: change VERSION and SHA256
# here, the file name in mobile/android/app/build.gradle, and the note in mobile/design/v0.7-plan.md.
set -euo pipefail
VERSION=2.0.3
SHA256=4c766e2e74c9d33d595338c21fe3b305c73ba45d47e96a235675c33142a2ec50
DEST="$(cd "$(dirname "$0")/.." && pwd)/android/app/libs"
FILE="$DEST/sherpa-onnx-$VERSION.aar"
mkdir -p "$DEST"
if [ -f "$FILE" ] && echo "$SHA256  $FILE" | sha256sum -c --quiet - 2>/dev/null; then
  echo "sherpa-onnx $VERSION already present and verified."
  exit 0
fi
curl -fsSL --retry 3 -o "$FILE" "https://github.com/k2-fsa/sherpa-onnx/releases/download/v$VERSION/sherpa-onnx-$VERSION.aar"
echo "$SHA256  $FILE" | sha256sum -c -

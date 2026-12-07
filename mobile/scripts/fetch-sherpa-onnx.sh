#!/usr/bin/env bash
# Downloads the pinned sherpa-onnx Android library (AAR) into mobile/android/app/libs and checks its SHA-256.
# CI runs this before Gradle; run it yourself once for a local build. To upgrade: change VERSION and SHA256
# here, the file name in mobile/android/app/build.gradle, and the note in mobile/design/v0.7-plan.md.
set -euo pipefail
# Stay on 1.x: sherpa-onnx 2.0 removed espeak-ng, so the Kokoro v0.19 and Piper packs Lector
# downloads produce no audio on 2.x (tested 7 Dec 2026). Moving to 2.x needs lexicon-based packs.
VERSION=1.13.8
SHA256=633c24321e06b1fe79feafa03ea16cbc0f8a286641e2da3559bac91bdb13bd96
DEST="$(cd "$(dirname "$0")/.." && pwd)/android/app/libs"
FILE="$DEST/sherpa-onnx-$VERSION.aar"
mkdir -p "$DEST"
if [ -f "$FILE" ] && echo "$SHA256  $FILE" | sha256sum -c --quiet - 2>/dev/null; then
  echo "sherpa-onnx $VERSION already present and verified."
  exit 0
fi
curl -fsSL --retry 3 -o "$FILE" "https://github.com/k2-fsa/sherpa-onnx/releases/download/v$VERSION/sherpa-onnx-$VERSION.aar"
echo "$SHA256  $FILE" | sha256sum -c -

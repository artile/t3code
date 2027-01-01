#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
KEY_DIR="${OPTIMUS_KEY_DIR:-/var/lib/optimus-desk-bridge}"
KEYSTORE_PATH="${OPTIMUS_KEYSTORE_PATH:-$KEY_DIR/optimus-desk-android.jks}"
KEYPASS_FILE="${OPTIMUS_KEYPASS_FILE:-$KEY_DIR/optimus-desk-android.keypass}"
OUT_APK="${OPTIMUS_OUT_APK:-$KEY_DIR/optimus-desk.apk}"
GRADLE_VERSION="8.10.2"
SDK_IMAGE="${ANDROID_SDK_IMAGE:-ghcr.io/cirruslabs/android-sdk:35}"
GRADLE_CACHE_VOL="optimus-desk-android-gradle-cache"

if [ ! -f "$KEYSTORE_PATH" ] || [ ! -s "$KEYPASS_FILE" ]; then
  echo "Missing signing keystore or keypass file: $KEYSTORE_PATH / $KEYPASS_FILE" >&2
  exit 1
fi

docker volume create "$GRADLE_CACHE_VOL" >/dev/null

docker run --rm \
  -v "$SCRIPT_DIR:/work" \
  -v "$KEYSTORE_PATH:/run/secrets/optimus-desk.jks:ro" \
  -v "$KEYPASS_FILE:/run/secrets/optimus-desk.keypass:ro" \
  -v "$GRADLE_CACHE_VOL:/root/.gradle" \
  -w /work \
  -e OPTIMUS_KEYSTORE_PATH=/run/secrets/optimus-desk.jks \
  -e OPTIMUS_KEY_ALIAS=optimus-desk \
  "$SDK_IMAGE" \
  bash -euo pipefail -c "
    KEYPASS=\"\$(tr -d '\r\n' < /run/secrets/optimus-desk.keypass)\"
    export OPTIMUS_KEYSTORE_PASSWORD=\"\$KEYPASS\"
    export OPTIMUS_KEY_PASSWORD=\"\$KEYPASS\"

    GRADLE_DIST_DIR=/root/.gradle/dists/gradle-${GRADLE_VERSION}
    if [ ! -x \"\$GRADLE_DIST_DIR/bin/gradle\" ]; then
      mkdir -p /root/.gradle/dists
      curl -fsSL \"https://services.gradle.org/distributions/gradle-${GRADLE_VERSION}-bin.zip\" -o /tmp/gradle.zip
      unzip -q /tmp/gradle.zip -d /root/.gradle/dists
      rm -f /tmp/gradle.zip
    fi
    GRADLE=\"\$GRADLE_DIST_DIR/bin/gradle\"

    \"\$GRADLE\" --no-daemon testDebugUnitTest testReleaseUnitTest assembleRelease

    APK_PATH=/work/app/build/outputs/apk/release/app-release.apk
    \"\$ANDROID_HOME/build-tools/35.0.0/apksigner\" verify --verbose --print-certs \"\$APK_PATH\"
    \"\$ANDROID_HOME/build-tools/35.0.0/aapt2\" dump badging \"\$APK_PATH\" | awk 'NR <= 30'
  "

install -m 0644 "$SCRIPT_DIR/app/build/outputs/apk/release/app-release.apk" "$OUT_APK"
sha256sum "$OUT_APK"
ls -lh "$OUT_APK"

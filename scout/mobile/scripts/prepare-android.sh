#!/usr/bin/env bash
# Generates (if needed) and patches the Android project. Runs in GitHub Actions after npm install.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -d android ] || npx cap add android
npx capacitor-assets generate --android --iconBackgroundColor '#2b321a' --splashBackgroundColor '#1a2014' >/dev/null
if [ -f config/google-services.json ]; then cp config/google-services.json android/app/google-services.json; else echo "::warning::No google-services.json yet: push alerts and Google sign-in won't work in this build"; fi
# Version: versionCode must go up with every Play upload.
sed -i -E "s/versionCode [0-9]+/versionCode ${VERSION_CODE:-1}/; s/versionName \"[^\"]+\"/versionName \"${VERSION_NAME:-1.0}\"/" android/app/build.gradle
npx cap sync android
grep -E "versionCode|versionName|applicationId" android/app/build.gradle

#!/usr/bin/env bash
# Generates (if needed) and patches the iOS project. Runs on a macOS runner after npm install.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -d ios ] || npx cap add ios
npx capacitor-assets generate --ios --iconBackgroundColor '#2b321a' --splashBackgroundColor '#1a2014' >/dev/null
[ -f config/GoogleService-Info.plist ] && cp config/GoogleService-Info.plist ios/App/App/GoogleService-Info.plist || echo "::warning::No GoogleService-Info.plist yet"
APPDELEGATE=ios/App/App/AppDelegate.swift
# Push alerts: hand the APNs device token to Firebase Messaging (per the plugin's setup guide).
if ! grep -q capacitorDidRegisterForRemoteNotifications "$APPDELEGATE"; then
  python3 - "$APPDELEGATE" <<'PY'
import sys,re
p=sys.argv[1];s=open(p).read()
add='''
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }
'''
i=s.rstrip().rfind('}')
s=s[:i]+add+s[i:]
open(p,'w').write(s)
PY
fi
ruby scripts/patch-ios.rb
npx cap sync ios

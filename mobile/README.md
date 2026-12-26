# RM Automation — Native Mobile App (Android & iOS)

This folder wraps **RM Automation** (`https://mulakhail.rmautomation.workers.dev`) as a real installable native mobile app using **Capacitor 7**, matching the Electron desktop app in `../desktop`.

## Features
- Real Android `.apk` (and iOS `.ipa` ready via Xcode on macOS)
- Native dark Obsidian status bar & splash screen (`#090a0d`)
- Bilingual (Pashto RTL + English) offline fallback screen (`www/offline.html`)
- External browser handling note for Google Drive OAuth (Google blocks OAuth inside embedded WebViews; open `/auth/google/*` in Chrome Custom Tabs / system browser when signing in with Google)

## Option 1: Build APK Automatically on GitHub (No Android Studio Needed)
1. Push this repository to GitHub.
2. Open your repo → **Actions** tab → **Build RM Automation Mobile (Android APK)**.
3. Click **Run workflow**.
4. When finished, download **RM-Automation-Android-APK** and install the `.apk` on your Android phone.

## Option 2: Build Locally (Requires Android Studio + Java 21)
```bash
cd mobile
npm install
npx cap add android
npx cap sync android
npx cap open android
```
Then inside Android Studio click **Build → Build Bundle(s) / APK(s) → Build APK(s)**.

## Note on Release Signing
The GitHub workflow produces a ready-to-install **debug APK** for direct sideloading. For Google Play Store publishing, generate a keystore and run `./gradlew assembleRelease` or `./gradlew bundleRelease`.

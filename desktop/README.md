# RM Automation Desktop (Electron)

Wraps `https://mulakhail.rmautomation.workers.dev` into a standalone Windows/macOS desktop app with the RM Automation icon, persistent sessions, external browser Google Drive OAuth support, and **built-in automatic updates**.

## How Updates Work (Install Once, Never Re-Download)
1. **Website / UI / Feature Updates** (colors, buttons, Zernio keys, schedules, backend fixes):
   - The Electron app clears its HTTP cache on startup while keeping your login saved, so every deployed website update appears **automatically inside the app** without rebuilding or re-downloading the `.exe`.
   - While the app is open, an in-app **Update Now** banner appears automatically when a new web version is deployed.
2. **Desktop `.exe` Shell Updates** (`desktop/main.js`, icon, Electron engine):
   - Bump `version` in `desktop/package.json` (for example `1.1.0` -> `1.2.0`) and run the GitHub Actions workflow.
   - GitHub Actions publishes `latest.yml` + `RM-Automation-Setup-*.exe` to **GitHub Releases**.
   - Every installed copy of **`RM-Automation-Setup-*.exe`** downloads the new `.exe` in the background and shows the **Update Now** button inside the app to install and restart automatically.
   - *Note*: Auto-updating the `.exe` itself requires the **Setup** installer (not Portable) and a **Public** GitHub repository (GitHub Releases without a token).

## Build `.exe` Automatically on GitHub (Recommended)
1. Push your repository to GitHub.
2. Open your repository on GitHub -> click the **Actions** tab.
3. Click **Build RM Automation Desktop (.exe)** -> **Run workflow** (or push a tag like `v1.1.0`).
4. Wait ~2 minutes, then download `RM-Automation-Setup-*.exe` once from **Releases** (or **Artifacts**).

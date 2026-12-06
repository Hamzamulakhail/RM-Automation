# RM Automation — Free Multi-Server Upload Relay

Deploy this tiny zero-dependency Cloudflare Worker onto **any free Cloudflare account** (or multiple accounts — e.g., one per customer or per Facebook Page) so uploads to Meta Graph API do not originate from a single Worker/IP.

## Quick Setup (2 Minutes)

```bash
cd relay-worker
npx wrangler deploy
npx wrangler secret put RELAY_SECRET
```

1. Enter any strong secret password when prompted for `RELAY_SECRET` (for example `my-page1-relay-secret`).
2. Copy the deployed Worker HTTPS URL (`https://rm-upload-relay.<your-subdomain>.workers.dev`).
3. Open **RM Automation** -> open any Page's **Schedule / Settings** drawer -> expand **Dedicated Upload Server (Relay)** -> paste the URL + Secret -> click **Test Server** -> **Save**.

All scheduled & "Post Now" uploads for that Page will automatically stream through that relay Worker to Facebook!

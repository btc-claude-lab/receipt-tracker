# Receipt tracker

A phone app for tracking spending from receipt photos. The app reads each receipt (store, date, total, items)
on the phone with open-source text recognition (Tesseract), you check it before it's saved, and Claude gives
you advice on where to save money. Scanning, tracking, insights and backups work with no account or key;
only the advice needs a Claude API key.

It's a web app you install from Chrome on Android, so it gets its own icon and window, and the
**Take a photo** button opens a camera viewfinder inside the app.

## How it works

- `public/index.html` is the whole app. Receipts and settings are saved on the phone (browser storage),
  never on a server. Use **Settings → Export backup** now and then.
- `public/local.js` reads receipts on the phone: Tesseract (in `public/ocr/`, English) turns the photo into
  text, then rules pick out the store, date, total, items and a category. Photos never leave the phone.
- `src/ai.js` asks Claude (model `claude-opus-5-6`) for advice, with your own API key, which is stored on the
  phone only and sent only to `api.anthropic.com`. It sends category totals and monthly figures, plus store
  names and frequent items unless web sources are on. It's bundled to `public/ai.js` by `npm run build`.
- `.github/workflows/pages.yml` publishes `public/` to GitHub Pages on every push to `main`.

## Set up

1. For advice only: get a Claude API key at https://platform.claude.com (API usage is billed there, separately from a claude.ai plan;
   Max, Ultra and Team plans include monthly API credits you can claim under claude.ai → Settings → Billing).
2. Open the app's GitHub Pages address in Chrome on your phone, then ⋮ → **Install app**.
3. To get advice, open the app, tap **Add API key** under the advice section, paste the key and save.

## Develop

```
npm ci
npm run build
npx http-server public
```

# Creation Agent — One‑Click Railway

Voice or text → commands that scrape leads, place calls, pitch, and fulfill orders through Make.com.

## One‑Click Deploy (Railway)
1) Create a new project at https://railway.app/new
2) **Deploy from GitHub** (upload this repo) or **Deploy from Template** if you fork it public.
3) Set the Variables shown by Railway (TELEGRAM_TOKEN, OPENAI_API_KEY, MAKE_WEBHOOK_URL, etc.).
4) After deploy, set Telegram webhook:
```
curl -X POST "https://api.telegram.org/bot$TELEGRAM_TOKEN/setWebhook" \
  -d "url=https://<your-railway-url>/webhook/telegram"
```

## Make.com Blueprint
Import `make_blueprint_full.json`. It includes routes for:
- `scrape_leads` → Apify Actor / Scraper → Google Sheets → return CSV link
- `call_prospect` → Twilio/Air.ai call → log outcome
- `stripe_checkout` → Stripe Checkout Session → return URL
- `fulfill_order` → Generate docs in Google Docs/Drive → Email delivery
- `content_publish` → WordPress post → notify Slack/Email

## Usage (Telegram DM to your bot)
- “Scrape leads for medical spas in Sarasota with emails”
- “Call +1XXXXXXXXXX. Use the $297/mo social content pitch.”
- “Pitch product: 30s pitch for $297/mo social pack. auto_call true phone +1XXXXXXXXXX”
- “Fulfill order 123 to john@domain.com with PDF package”
- “Draft blog on best cold plunge tubs under $1500” → “post this”

## Notes
- Outbound calling uses Make.com’s Twilio or Air.ai modules. Configure in Make.
- Lead scraping relies on Apify (or your preferred source). Update source modules as needed.
- Keep operations legal and compliant (TCPA, consent, privacy laws).

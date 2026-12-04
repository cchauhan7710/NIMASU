# NIMASU — Boutique & B2B Sourcing Platform

**Pretty Things • Pretty Life**

A Pink & Pista themed boutique & B2B sourcing storefront with product upload, visual & similarity search, landed-cost estimation, 1-click WhatsApp ordering, and automatic email alerts for orders and customer inquiries.

## Features
- **Catalog & Product Upload:** Browse by category (`Hair Accessories`, `Jewellery & Bangles`, `Beauty & Nails`, `Bottles & Tumblers`, `Gifts & Decor`) or upload new products with photos (`POST /api/products`).
- **1-Click WhatsApp Ordering:** Every product redirects to WhatsApp with product title, ID, category, unit price, quantity, MOQ, and estimated total pre-filled.
- **Order & Inquiry Email Alerts:** Built-in zero-dependency TLS SMTP mailer (`backend/mailer.js`) notifies you via email whenever a customer places an order (`POST /api/orders`) or asks a question (`POST /api/inquiries`).
- **Visual Search, Cost Estimator & Listing Generator:** Includes visual tag matching, 18% GST + shipping landed-cost calculator, and SEO listing copy generator.

## Local Setup
Run these commands from the project root. The server loads local environment variables from `backend/.env`.
Set `MONGO_URI` for a MongoDB cluster that supports transactions. Optionally set `MONGO_DB_NAME` to override the database in the URI, or the default `nimasu` database when the URI has no database. Set the three Cloudinary settings to enable product image uploads.

```bash
npm ci
npm run migrate:data
```

The migration imports legacy JSON records from `backend/data/` and uploads legacy product photos from `backend/uploads/`. It skips records already present in MongoDB. Run it before first startup with an existing catalog. The JSON source files can be retained as migration backups. Runtime writes go to MongoDB.

```bash
npm start
```
Open `http://localhost:3000`.

Run tests:
```bash
npm test
```

Tests create and remove a temporary database on the configured MongoDB cluster. New customer accounts use an email address and password. Existing phone accounts can still sign in with their phone number. The separate Store Admin login uses `NIMASU_ADMIN_ID` and `NIMASU_ADMIN_PASSWORD`. Serve production over HTTPS.

## Store Admin two-step verification

1. Run `npm run setup:admin-mfa` privately. In your authenticator app, add a time-based account named NIMASU Store Admin using the setup key printed as `NIMASU_ADMIN_TOTP_SECRET`.
2. Keep the backup codes in a secure place. Add the printed `NIMASU_ADMIN_TOTP_SECRET` and `NIMASU_ADMIN_RECOVERY_HASHES` values in Render's Environment settings or in your local `backend/.env`.
3. Redeploy or restart the server, then sign in with the admin password followed by the six-digit code. Each backup code can be used once.

Two-step verification is enabled when the authenticator secret is configured. The admin password still applies and customer accounts use their existing login.

## Project Structure

- `frontend/` contains the storefront HTML, styles, browser scripts, and bundled assets.
- `backend/` contains the Node server, MongoDB access, authentication, mailer, tests, and migration sources.

## Deployment (Render / Railway / Node Hosting)
1. Start command: `npm start`
2. Set `MONGO_URI`, the Cloudinary settings, and `NIMASU_ADMIN_PASSWORD` in your hosting dashboard. Keep credentials out of Git.
3. Optional environment variables for live Gmail alerts:
   - `PORT` (automatically set by host, defaults to `3000`)
   - `ADMIN_EMAIL` (your email to receive order & inquiry alerts)
   - `SMTP_HOST` (default: `smtp.gmail.com`)
   - `SMTP_PORT` (default: `465`)
   - `SMTP_USER` (your Gmail address)
   - `SMTP_PASS` (your 16-character Gmail App Password)

When the SMTP username, password, or recipient is missing, notifications are logged in MongoDB. After you supply those settings, new orders and inquiries trigger email delivery.

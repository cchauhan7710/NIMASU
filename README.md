# NIMASU — Boutique & B2B Sourcing Platform

**Pretty Things • Pretty Life**

A Pink & Pista themed boutique & B2B sourcing storefront with product upload, visual & similarity search, landed-cost estimation, 1-click WhatsApp ordering, and automatic email alerts for orders and customer inquiries.

## Features
- **Catalog & Product Upload:** Browse by category (`Hair Accessories`, `Jewellery & Bangles`, `Beauty & Nails`, `Bottles & Tumblers`, `Gifts & Decor`) or upload new products with photos (`POST /api/products`).
- **1-Click WhatsApp Ordering:** Every product redirects to WhatsApp with product title, ID, category, unit price, quantity, MOQ, and estimated total pre-filled.
- **Order & Inquiry Email Alerts:** Built-in zero-dependency TLS SMTP mailer (`mailer.js`) notifies you via email whenever a customer places an order (`POST /api/orders`) or asks a question (`POST /api/inquiries`).
- **Visual Search, Cost Estimator & Listing Generator:** Includes visual tag matching, 18% GST + shipping landed-cost calculator, and SEO listing copy generator.

## Local Setup
```bash
npm start
```
Open `http://localhost:3000`.

Run tests:
```bash
npm test
```

## Deployment (Render / Railway / Node Hosting)
1. Start command: `npm start`
2. Optional environment variables for live Gmail alerts:
   - `PORT` (automatically set by host, defaults to `3000`)
   - `ADMIN_EMAIL` (your email to receive order & inquiry alerts)
   - `SMTP_HOST` (default: `smtp.gmail.com`)
   - `SMTP_PORT` (default: `465`)
   - `SMTP_USER` (your Gmail address)
   - `SMTP_PASS` (your 16-character Gmail App Password)

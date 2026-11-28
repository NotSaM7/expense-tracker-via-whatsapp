# WhatsApp Expense Tracker

A personal expense tracker that works entirely through WhatsApp. Send a message, get your spending tracked — no app required.

**Stack:** React · TypeScript · Vite · Node.js · Vercel Serverless · Supabase (PostgreSQL)

---

## Prerequisites

- [Node.js](https://nodejs.org/) 18+
- [Vercel CLI](https://vercel.com/docs/cli): `npm i -g vercel`
- A [Supabase](https://supabase.com) project (free tier works)
- A [Meta Developer](https://developers.facebook.com/) app with WhatsApp Cloud API access

---

## 1 · Create a Supabase Project

1. Go to [supabase.com](https://supabase.com) → **New project**
2. Choose a name, password, and region → **Create project**
3. Once ready, go to **Settings → API** and copy:
   - **Project URL** → `SUPABASE_URL`
   - **service_role** key (secret) → `SUPABASE_SERVICE_ROLE_KEY`

---

## 2 · Run the Schema

1. In your Supabase project, navigate to **Database → SQL editor → New query**
2. Paste the contents of [`supabase/schema.sql`](./supabase/schema.sql)
3. Click **Run**

This creates four tables: `accounts`, `transactions`, `budget`, `user_state`.

---

## 3 · Set Environment Variables Locally

Copy the example file and fill in your values:

```bash
cp .env.example .env.local
```

Edit `.env.local`:

```env
SUPABASE_URL=https://your-project-ref.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key

WHATSAPP_TOKEN=your-whatsapp-bearer-token
WHATSAPP_PHONE_NUMBER_ID=your-phone-number-id
WHATSAPP_VERIFY_TOKEN=any-random-secret-you-choose
MY_WHATSAPP_NUMBER=919876543210   # E.164 format, no + prefix
```

> ⚠️ **Never commit `.env.local`** — it is already in `.gitignore`.

---

## 4 · Run Locally

You need two terminals:

**Terminal 1 — Vercel dev server (serves /api routes):**

```bash
vercel dev
```

This reads `.env.local` automatically and runs your serverless functions locally on port 3000.

**Terminal 2 — Vite frontend:**

```bash
npm run dev
```

The Vite dev server proxies `/api/*` to `localhost:3000` (configured in `vite.config.ts`).

Open [http://localhost:5173](http://localhost:5173).

---

## 5 · Test the Database Connection

With both servers running, visit:

```
http://localhost:3000/api/test-db
```

You should get:

```json
{ "ok": true, "accounts": [] }
```

If you see an error, double-check your `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`.

---

## 6 · Set Env Vars in Vercel

```bash
vercel env add SUPABASE_URL
vercel env add SUPABASE_SERVICE_ROLE_KEY
vercel env add WHATSAPP_TOKEN
vercel env add WHATSAPP_PHONE_NUMBER_ID
vercel env add WHATSAPP_VERIFY_TOKEN
vercel env add MY_WHATSAPP_NUMBER
```

Or set them in the Vercel dashboard: **Project → Settings → Environment Variables**.

---

## 7 · Deploy to Vercel

```bash
vercel deploy
```

For production:

```bash
vercel --prod
```

After deploying, register your webhook URL in the Meta Developer Console:

```
https://your-project.vercel.app/api/webhook
```

Set the **Verify Token** to the same value as `WHATSAPP_VERIFY_TOKEN`.

---

## Project Structure

```
/
├── api/                  Vercel serverless functions (one file = one route)
│   ├── webhook.ts        POST/GET — WhatsApp webhook receiver
│   └── test-db.ts        GET  — Supabase connectivity smoke test
│
├── lib/                  Shared backend logic (imported by /api)
│   ├── supabase.ts       Typed Supabase client (service-role)
│   └── types.ts          TypeScript types for all DB tables
│
├── src/                  React frontend (Vite + TS)
│   ├── App.tsx
│   ├── main.tsx
│   └── index.css         Dark theme design system
│
├── supabase/
│   └── schema.sql        Full PostgreSQL schema
│
├── vercel.json           Vercel build + function config
├── vite.config.ts        Vite config with /api proxy
├── tsconfig.json         Frontend TypeScript config
└── tsconfig.api.json     API/lib TypeScript config
```

---

## Roadmap

- [ ] WhatsApp message parser (amount · type · category extraction)
- [ ] Transaction CRUD logic in `/lib`
- [ ] Budget tracking and alerts
- [ ] Salary detection and confirmation flow
- [ ] Dashboard UI with charts and filters
- [ ] Monthly summary via WhatsApp

## Gmail bank alert import

A private Google Apps Script checks for new bank alerts every five minutes. It reads messages from configured senders, checks Gmail's sender authentication, and sends the amount, debit/credit direction, tracker account, Gmail message ID and receipt time to the tracker. The body stays in Gmail. Google manages the background authorization. [Google's installable trigger guide](https://developers.google.com/apps-script/guides/triggers/installable)

1. Create or select the corresponding bank account in the tracker. Use a separate sender mapping for each bank. Use a sender only if its alerts belong to one tracker account.
2. Run [the Gmail migration](supabase/gmail-import.sql) in the same Supabase SQL editor used for the original schema. Set `GMAIL_IMPORT_SECRET` to a new random secret in the tracker's Vercel production environment, then deploy the updated project.
3. In the Gmail account receiving alerts, create a private project at [Google Apps Script](https://script.google.com/home). Copy [Code.gs](gmail/Code.gs) into the editor. In Project Settings enable “Show appsscript.json manifest file in editor”, then replace the manifest with [appsscript.json](gmail/appsscript.json). It enables the read-only Gmail service. If using your own standard Cloud project, enable Gmail API there as well. [Google's advanced Gmail service](https://developers.google.com/apps-script/advanced/gmail)
4. In Project Settings → Script Properties, add `TRACKER_URL` (your deployed HTTPS origin) and `GMAIL_IMPORT_SECRET` (the same secret). By default, alerts from `transaction.alerts@idfcfirstbank.com` go to the tracker account named `IDFC`. If your account has a different name or you track additional banks, set `BANK_SENDERS` to the complete mapping, for example `{"transaction.alerts@idfcfirstbank.com":"IDFC Savings","notify@other.example":"Savings"}`. Use exact tracker account names and lowercase sender addresses.
5. Save and run `connectGmail` once, authorizing Google when prompted. New alerts received after connection are eligible. Open Apps Script → Executions to check runs and skipped message IDs. Confirm the first debit and credit in the dashboard. To pause, delete the `syncBankMail` trigger in Apps Script → Triggers.

Parsing supports INR amounts next to completed transaction wording such as “debited by INR 1,250.00” and “Rs. 500 has been credited”. Unsupported formats and ambiguous alerts are skipped. Imported entries use the email receipt time. Each Gmail message is recorded once across retries. A separately entered WhatsApp transaction or a second email for the same payment has its own identity.

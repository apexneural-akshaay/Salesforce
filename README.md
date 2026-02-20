# Salesforce Data Manager — Multi-User OAuth

Works exactly like **"Sign in with Google"** — users just click a button
and connect their own Salesforce account. No credentials anywhere in the UI.

---

## How it works

```
User clicks "Connect with Salesforce"
    ↓
Redirected to Salesforce login (salesforce.com)
    ↓
User logs in with their own SF username & password
    ↓
Redirected back → their data loads automatically
```

Each user gets their own isolated session. Multiple users can be connected
simultaneously, each seeing their own org's data.

---

## Developer Setup (one-time only)

### 1. Where to get Consumer Key and Consumer Secret (SF_CLIENT_ID & SF_CLIENT_SECRET)

You get these from a **Connected App** inside your Salesforce org. Only an admin (or someone with "Create and Manage Connected Apps") can create one.

| Step | What to do |
|------|------------|
| 1 | Log in to [Salesforce](https://login.salesforce.com) (or [Sandbox](https://test.salesforce.com) if you use one). |
| 2 | Click the **gear icon** (⚙️) → **Setup**. |
| 3 | In the Quick Find box (left), type **App Manager** and open it. |
| 4 | Click **New Connected App**. |
| 5 | Fill in **Connected App Name** (e.g. `My Data Manager`) and **Contact Email**. |
| 6 | Check **Enable OAuth Settings**. |
| 7 | Set **Callback URL** to exactly: `http://localhost:3001/auth/callback` |
| 8 | Under **Selected OAuth Scopes**, add: `Access and manage your data (api)`, `Access your basic information (openid, profile, email)`, `Perform requests at any time (refresh_token, offline_access)`. |
| 9 | Click **Save**. Wait 2–10 minutes for the app to activate. |
| 10 | On the App Manager list, find your app → click the **dropdown (▼)** → **Manage Consumer Details**. Confirm if prompted. |
| 11 | You will see **Consumer Key** and **Consumer Secret**. Copy them. |
| 12 | **Consumer Key** → use as `SF_CLIENT_ID` in `.env`. **Consumer Secret** → use as `SF_CLIENT_SECRET` in `.env`. |

- **Consumer Key** = `SF_CLIENT_ID` (long string, often starts with something like `3MVG9...`)
- **Consumer Secret** = `SF_CLIENT_SECRET` (even longer hex string). You may need to click **Click to reveal** to see it.

If you don’t see **New Connected App** or **Manage Consumer Details**, ask your Salesforce admin for a Connected App or for the Consumer Key and Consumer Secret of an existing one.

### 2. Configure .env

```bash
cp .env.example .env
# Edit .env — fill in SF_CLIENT_ID and SF_CLIENT_SECRET
```

### 3. Run

```bash
npm install
npm start          # backend → http://localhost:3001
npx serve . -p 3000  # frontend → http://localhost:3000
```

### 4. Share with users

Users visit your URL and click **"Continue with Salesforce"**.
That's it. They log into their own org — no setup needed on their end.

---

## Features

- **Multi-user** — each user connects their own Salesforce account
- **Production + Sandbox** — separate buttons for each environment
- **Auto token refresh** — sessions stay alive for 8 hours
- **Custom objects** — lists all `__c` objects from the user's org
- **Full CRUD** — create, read, update, delete records
- **Smart forms** — fields auto-generate based on type (picklist → dropdown, boolean → toggle, date → date picker, etc.)
- **Search & pagination** — client-side filtering + 25-per-page navigation

---

## Troubleshooting

- **"missing required code challenge"** — Your Connected App has **Require PKCE** enabled. The app sends `code_challenge`; if you still see this, try: (1) restart the backend (`npm start`), (2) hard refresh or use an incognito window so the browser doesn’t use a cached redirect, (3) click **Continue with Salesforce** again. If it persists, in the Connected App you can uncheck **Require Proof Key for Code Exchange (PKCE)** under Security (then the app will work without PKCE).

- **"OAUTH_APPROVAL_ERROR_GENERIC" / "An unexpected error has occurred during authentication"** — This is a **Salesforce Connected App configuration** issue, not an app bug. Fix it in Salesforce:
  1. **Setup → App Manager** → open your Connected App → **Edit**.
  2. Under **Policies** (or **App Authorization**):
     - Set **Permitted Users** to **"All users may self-authorize"** (so any user can approve the app without admin pre-authorization).
  3. Under **Policies**:
     - **IP Relaxation** → set to **"Relax IP restrictions"** (or add your IP if you prefer).
  4. **Save**. Wait a few minutes, then try **Continue with Salesforce** again.
  5. If it still fails: in **Setup** search **"Connected Apps"** → **Manage Connected Apps** → find your app and ensure it’s **Enabled** and not blocked. Some orgs require **"Approve Uninstalled Connected Apps"** on the user’s profile or permission set; ask your admin if needed.

  6. **Try without PKCE:** In the Connected App, under **Security**, **uncheck** “Require Proof Key for Code Exchange (PKCE)”. Save. In your project `.env` add: `USE_PKCE=false`. Restart the backend (`npm start`), then try **Continue with Salesforce** again. Many generic approval errors go away when PKCE is off.

---

## For Production Deployment

1. Change `SF_REDIRECT_URI` to your real domain: `https://yourdomain.com/auth/callback`
2. Update the same callback URL in your Salesforce Connected App
3. Set `FRONTEND_URL` to your frontend domain
4. Use a proper session store (Redis) instead of in-memory
5. Set `secure: true` on cookies and serve over HTTPS



#how to run

#npm start
#npx serve . -p 3000   
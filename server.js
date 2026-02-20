/**
 * Salesforce OAuth Server — Multi-User
 * =====================================
 * Works exactly like "Sign in with Google".
 * Users click a button → log into their own Salesforce org → done.
 * Each user gets their own independent session.
 *
 * ONE-TIME SETUP (you, the developer):
 *   1. Create a Salesforce Connected App (see README)
 *   2. Copy .env.example → .env and fill in your Connected App credentials
 *   3. npm install && node server.js
 *
 * Users need NOTHING — they just click "Connect with Salesforce".
 */

require("dotenv").config();
const express     = require("express");
const axios       = require("axios");
const cors        = require("cors");
const session     = require("express-session");
const crypto      = require("crypto");

const app  = express();
const PORT = process.env.PORT || 3001;

// ─── App config ───────────────────────────────────────────────────────────────
const SF_CLIENT_ID     = process.env.SF_CLIENT_ID;
const SF_CLIENT_SECRET = process.env.SF_CLIENT_SECRET;
const SF_REDIRECT_URI  = process.env.SF_REDIRECT_URI  || "http://localhost:3001/auth/callback";
const FRONTEND_URL     = process.env.FRONTEND_URL     || "http://localhost:3000";
const SESSION_SECRET   = process.env.SESSION_SECRET   || crypto.randomBytes(32).toString("hex");
const OAUTH_SCOPE      = process.env.OAUTH_SCOPE      || "full refresh_token offline_access openid profile email";
const USE_PKCE         = process.env.USE_PKCE !== "false";  // set USE_PKCE=false in .env to disable (then uncheck PKCE in Connected App)

// Validate required config
if (!SF_CLIENT_ID || !SF_CLIENT_SECRET) {
  console.error("\n❌  Missing SF_CLIENT_ID or SF_CLIENT_SECRET in .env");
  console.error("   See README for Connected App setup instructions.\n");
  process.exit(1);
}

// ─── Middleware ────────────────────────────────────────────────────────────────
app.use(cors({ origin: FRONTEND_URL, credentials: true }));
app.use(express.json());
app.use(session({
  secret:            SESSION_SECRET,
  resave:            false,
  saveUninitialized: false,
  cookie: {
    secure:   false,        // set true if using HTTPS
    httpOnly: true,
    maxAge:   8 * 60 * 60 * 1000,  // 8 hours
  },
}));

// Root: avoid "Cannot GET /" when opening backend URL; point users to frontend
app.get("/", (req, res) => {
  res.redirect(FRONTEND_URL);
});

// ─── Helpers ──────────────────────────────────────────────────────────────────
function requireAuth(req, res, next) {
  if (!req.session.sf) return res.status(401).json({ error: "Not authenticated" });
  next();
}

async function sfGet(session, path) {
  const { data } = await axios.get(`${session.instanceUrl}${path}`, {
    headers: { Authorization: `Bearer ${session.accessToken}` },
  });
  return data;
}

async function sfPost(session, path, body) {
  const { data } = await axios.post(`${session.instanceUrl}${path}`, body, {
    headers: { Authorization: `Bearer ${session.accessToken}`, "Content-Type": "application/json" },
  });
  return data;
}

async function sfPatch(session, path, body) {
  await axios.patch(`${session.instanceUrl}${path}`, body, {
    headers: { Authorization: `Bearer ${session.accessToken}`, "Content-Type": "application/json" },
  });
}

async function sfDelete(session, path) {
  await axios.delete(`${session.instanceUrl}${path}`, {
    headers: { Authorization: `Bearer ${session.accessToken}` },
  });
}

async function tryRefresh(req) {
  const sf = req.session.sf;
  if (!sf?.refreshToken) throw new Error("No refresh token");
  const resp = await axios.post(
    `${sf.loginUrl}/services/oauth2/token`,
    new URLSearchParams({
      grant_type:    "refresh_token",
      client_id:     SF_CLIENT_ID,
      client_secret: SF_CLIENT_SECRET,
      refresh_token: sf.refreshToken,
    }),
    { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
  );
  req.session.sf.accessToken = resp.data.access_token;
}

// Retry wrapper — auto-refresh on 401
async function withRetry(req, res, fn) {
  try {
    return await fn();
  } catch (err) {
    if (err.response?.status === 401 && req.session.sf?.refreshToken) {
      try {
        await tryRefresh(req);
        return await fn();
      } catch (refreshErr) {
        req.session.destroy(() => {});
        res.status(401).json({ error: "Session expired. Please reconnect." });
        throw new Error("Session expired"); // response already sent; prevent double-send in route
      }
    }
    const msg = err.response?.data?.[0]?.message || err.response?.data || err.message;
    throw new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
  }
}

// ─── OAuth Routes ──────────────────────────────────────────────────────────────

// PKCE helpers (required when Connected App has "Require Proof Key for Code Exchange" enabled)
function base64UrlEncode(buf) {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
}
function generatePkce() {
  const codeVerifier = base64UrlEncode(crypto.randomBytes(32));
  const codeChallenge = base64UrlEncode(
    crypto.createHash("sha256").update(codeVerifier).digest()
  );
  return { codeVerifier, codeChallenge };
}

/**
 * GET /auth/login?env=production|sandbox
 *
 * Redirects the user to Salesforce login with PKCE (code_challenge).
 * Prevents redirect caching so every click gets a fresh URL with code_challenge.
 */
app.get("/auth/login", (req, res) => {
  // Prevent browser from caching this redirect (stale redirect = missing code_challenge)
  res.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
  res.set("Pragma", "no-cache");
  res.set("Expires", "0");

  const env      = req.query.env === "sandbox" ? "sandbox" : "production";
  const loginUrl = env === "sandbox"
    ? "https://test.salesforce.com"
    : "https://login.salesforce.com";

  let codeVerifier = null;
  let codeChallenge = null;
  if (USE_PKCE) {
    const pkce = generatePkce();
    codeVerifier = pkce.codeVerifier;
    codeChallenge = pkce.codeChallenge;
    if (!codeChallenge || !codeVerifier) {
      console.error("PKCE generation failed");
      return res.redirect(`${FRONTEND_URL}?auth=error&reason=${encodeURIComponent("PKCE setup failed")}`);
    }
  }

  const state = base64UrlEncode(crypto.randomBytes(16));
  req.session.oauthState = { loginUrl, env, codeVerifier, state };

  const queryParts = [
    "response_type=code",
    "client_id=" + encodeURIComponent(SF_CLIENT_ID),
    "redirect_uri=" + encodeURIComponent(SF_REDIRECT_URI),
    "scope=" + encodeURIComponent(OAUTH_SCOPE),
    "prompt=login",
    "state=" + encodeURIComponent(state),
  ];
  if (USE_PKCE && codeChallenge) {
    queryParts.push("code_challenge=" + encodeURIComponent(codeChallenge));
    queryParts.push("code_challenge_method=S256");
  }
  const authorizeUrl = loginUrl + "/services/oauth2/authorize?" + queryParts.join("&");
  console.log("[auth/login] Redirecting to Salesforce (PKCE: " + USE_PKCE + ", scope: " + OAUTH_SCOPE.split(" ")[0] + "...)");

  req.session.save((err) => {
    if (err) {
      console.error("Session save error:", err);
      return res.redirect(`${FRONTEND_URL}?auth=error&reason=${encodeURIComponent("Session error")}`);
    }
    res.redirect(302, authorizeUrl);
  });
});

/**
 * GET /auth/callback
 *
 * Salesforce redirects here after the user logs in.
 * We exchange the code for tokens and store them in THIS user's session.
 */
app.get("/auth/callback", async (req, res) => {
  const { code, state: stateFromSalesforce, error, error_description } = req.query;

  if (error) {
    console.error("OAuth error:", error, error_description);
    const reason = (error_description || error || "OAuth error").toString();
    return res.redirect(`${FRONTEND_URL}?auth=error&reason=${encodeURIComponent(reason)}`);
  }

  if (!code) return res.redirect(`${FRONTEND_URL}?auth=error&reason=no_code`);

  const loginUrl     = req.session.oauthState?.loginUrl || "https://login.salesforce.com";
  const codeVerifier = req.session.oauthState?.codeVerifier;
  const savedState   = req.session.oauthState?.state;
  if (savedState && stateFromSalesforce !== savedState) {
    console.error("OAuth state mismatch");
    return res.redirect(`${FRONTEND_URL}?auth=error&reason=${encodeURIComponent("Invalid state - please try again")}`);
  }

  const tokenPayload = {
    grant_type:    "authorization_code",
    client_id:     SF_CLIENT_ID,
    client_secret: SF_CLIENT_SECRET,
    redirect_uri:  SF_REDIRECT_URI,
    code,
  };
  if (codeVerifier) tokenPayload.code_verifier = codeVerifier;

  try {
    const tokenRes = await axios.post(
      `${loginUrl}/services/oauth2/token`,
      new URLSearchParams(tokenPayload),
      { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
    );

    const { access_token, refresh_token, instance_url, id: idUrl } = tokenRes.data;

    // Fetch user identity from Salesforce
    const identity = await axios.get(idUrl, {
      headers: { Authorization: `Bearer ${access_token}` },
    });

    const { display_name, email, username, organization_id, photos } = identity.data;

    // Store everything in this user's session (isolated per user)
    req.session.sf = {
      accessToken:    access_token,
      refreshToken:   refresh_token,
      instanceUrl:    instance_url,
      loginUrl,
      orgId:          organization_id,
      user: {
        name:     display_name,
        email:    email || "",
        username: username,
        avatar:   photos?.thumbnail || null,
      },
    };

    delete req.session.oauthState;
    res.redirect(`${FRONTEND_URL}?auth=success`);
  } catch (err) {
    console.error("Callback error:", err.response?.data || err.message);
    res.redirect(`${FRONTEND_URL}?auth=error&reason=${encodeURIComponent("Token exchange failed")}`);
  }
});

// GET /auth/me — returns current user info (no tokens exposed)
app.get("/auth/me", (req, res) => {
  if (!req.session.sf) return res.json({ authenticated: false });
  const { user, orgId, instanceUrl } = req.session.sf;
  res.json({ authenticated: true, user, orgId, instanceUrl });
});

// POST /auth/logout — destroy this user's session only
app.post("/auth/logout", (req, res) => {
  req.session.destroy(() => res.json({ success: true }));
});

// ─── Salesforce Data API ───────────────────────────────────────────────────────
const SF_VERSION = "v59.0";
const sfUrl = (path) => `/services/data/${SF_VERSION}${path}`;

// List all custom objects (names ending in __c)
app.get("/api/objects", requireAuth, async (req, res) => {
  try {
    const data = await withRetry(req, res, () =>
      sfGet(req.session.sf, sfUrl("/sobjects"))
    );
    const custom = data.sobjects
      .filter(o => o.name.endsWith("__c") && o.queryable)
      .map(o => ({
        name:        o.name,
        label:       o.label,
        labelPlural: o.labelPlural,
        createable:  o.createable,
        updateable:  o.updateable,
        deletable:   o.deletable,
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
    res.json({ objects: custom });
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ error: err.message });
  }
});

// Describe object fields
app.get("/api/objects/:object/describe", requireAuth, async (req, res) => {
  try {
    const data = await withRetry(req, res, () =>
      sfGet(req.session.sf, sfUrl(`/sobjects/${req.params.object}/describe`))
    );
    res.json({
      label:       data.label,
      labelPlural: data.labelPlural,
      createable:  data.createable,
      updateable:  data.updateable,
      deletable:   data.deletable,
      fields: data.fields.map(f => ({
        name:           f.name,
        label:          f.label,
        type:           f.type,
        updateable:     f.updateable,
        createable:     f.createable,
        nillable:       f.nillable,
        unique:         f.unique,
        length:         f.length,
        picklistValues: f.picklistValues || [],
        referenceTo:    f.referenceTo || [],
        defaultValue:   f.defaultValue,
      })),
    });
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ error: err.message });
  }
});

// Query records
app.get("/api/objects/:object/records", requireAuth, async (req, res) => {
  const { object } = req.params;
  const limit = Math.min(Number(req.query.limit) || 100, 2000);

  try {
    // Describe to get queryable fields
    const desc = await withRetry(req, res, () =>
      sfGet(req.session.sf, sfUrl(`/sobjects/${object}/describe`))
    );
    const skip = ["address", "location", "base64", "complexvalue"];
    const fieldList = desc.fields
      .filter(f => !skip.includes(f.type))
      .map(f => f.name)
      .join(", ");

    const soql    = `SELECT ${fieldList} FROM ${object} ORDER BY CreatedDate DESC LIMIT ${limit}`;
    const encoded = encodeURIComponent(soql);
    const data    = await withRetry(req, res, () =>
      sfGet(req.session.sf, sfUrl(`/query?q=${encoded}`))
    );
    res.json({ records: data.records, totalSize: data.totalSize, done: data.done });
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ error: err.message });
  }
});

// Create record
app.post("/api/objects/:object/records", requireAuth, async (req, res) => {
  try {
    const data = await withRetry(req, res, () =>
      sfPost(req.session.sf, sfUrl(`/sobjects/${req.params.object}`), req.body)
    );
    res.json({ id: data.id, success: data.success });
  } catch (err) {
    if (!res.headersSent) res.status(400).json({ error: err.message });
  }
});

// Update record
app.patch("/api/objects/:object/records/:id", requireAuth, async (req, res) => {
  try {
    await withRetry(req, res, () =>
      sfPatch(req.session.sf, sfUrl(`/sobjects/${req.params.object}/${req.params.id}`), req.body)
    );
    res.json({ success: true });
  } catch (err) {
    if (!res.headersSent) res.status(400).json({ error: err.message });
  }
});

// Delete record
app.delete("/api/objects/:object/records/:id", requireAuth, async (req, res) => {
  try {
    await withRetry(req, res, () =>
      sfDelete(req.session.sf, sfUrl(`/sobjects/${req.params.object}/${req.params.id}`))
    );
    res.json({ success: true });
  } catch (err) {
    if (!res.headersSent) res.status(400).json({ error: err.message });
  }
});

// ─── Start ────────────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n✅  Salesforce OAuth server running on http://localhost:${PORT}`);
  console.log(`   Any user can now connect their Salesforce account.\n`);
});

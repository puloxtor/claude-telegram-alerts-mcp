// Telegram alerts for Claude: a small remote MCP server with one tool.
// Runs as a Cloudflare Worker, with no database and no dependencies.
// Secrets (Worker > Settings > Variables and Secrets):
//   BOT_TOKEN  the token from @BotFather
//   CHAT_ID    the only chat that messages can go to
//   PASSWORD   asked once, when Claude connects (16 characters or more)
// Changing BOT_TOKEN or PASSWORD signs every connected client out.

// Change these to taste: the start of each message, in any language.
const PREFIX = { done: "✅ Done: ", waiting: "⏳ Needs you: ", info: "🔔 " };
const MAX_LENGTH = 500;
const MIN_PASSWORD = 16;

const HOSTED_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const HOUR = 3600;

const TOOL = {
  name: "send_telegram_alert",
  title: "Send a Telegram alert",
  description:
    "Sends the user one short Telegram message. Use it only when the user has asked to be alerted, " +
    "in this conversation or in their standing instructions. Do not use it for routine progress updates. " +
    "Send one message when the work is done (done), when it needs the user's answer (waiting), " +
    "or for any other alert the user asked for (info).",
  inputSchema: {
    type: "object",
    properties: {
      kind: { type: "string", enum: Object.keys(PREFIX), description: "done, waiting or info" },
      message: {
        type: "string",
        minLength: 1,
        maxLength: MAX_LENGTH,
        description: "Plain text, in the user's language. Leave out passwords, keys and other sensitive data.",
      },
    },
    required: ["kind", "message"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
};

const enc = new TextEncoder();
const now = () => Math.floor(Date.now() / 1000);

const b64url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s) =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });

function signingKey(env) {
  return crypto.subtle.importKey(
    "raw", enc.encode(`${env.BOT_TOKEN}\n${env.PASSWORD}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"],
  );
}

// Signed values stand in for a database: <payload>.<signature>
async function seal(env, type, data, ttl) {
  const payload = b64url(enc.encode(JSON.stringify({ ...data, type, exp: now() + ttl })));
  return `${payload}.${b64url(await crypto.subtle.sign("HMAC", await signingKey(env), enc.encode(payload)))}`;
}

async function open(env, type, value) {
  try {
    const [payload, sig] = String(value).split(".");
    if (!(await crypto.subtle.verify("HMAC", await signingKey(env), fromB64url(sig), enc.encode(payload)))) return null;
    const data = JSON.parse(new TextDecoder().decode(fromB64url(payload)));
    return data.type === type && data.exp > now() ? data : null;
  } catch {
    return null;
  }
}

async function samePassword(given, expected) {
  const [a, b] = await Promise.all([given, expected].map((v) => crypto.subtle.digest("SHA-256", enc.encode(v))));
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

function allowedRedirect(uri) {
  if (uri === HOSTED_CALLBACK) return true;
  try {
    const u = new URL(uri);
    return u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname) && u.pathname === "/callback";
  } catch {
    return false;
  }
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function loginPage(params, error = "") {
  const hidden = ["redirect_uri", "state", "code_challenge"]
    .map((k) => `<input type="hidden" name="${k}" value="${esc(params.get(k) || "")}">`).join("");
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Telegram alerts</title><style>body{font:17px system-ui;max-width:22rem;margin:15vh auto;padding:0 1rem}
input,button{font:inherit;width:100%;box-sizing:border-box;padding:.6rem;margin:.4rem 0}</style>
<h1 style="font-size:1.3rem">Connect Claude to Telegram</h1>
<p>After you sign in, you go back to <b>${esc(new URL(params.get("redirect_uri")).hostname)}</b>.</p>
${error ? `<p role="alert" style="color:#b00020">${esc(error)}</p>` : ""}
<form method="post" action="/authorize">${hidden}<label>Password<input type="password" name="password" autofocus required></label>
<button>Connect</button></form></html>`;
  return new Response(html, {
    status: error ? 403 : 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
    },
  });
}

async function authorize(request, env) {
  const post = request.method === "POST";
  const params = post ? new URLSearchParams(await request.text()) : new URL(request.url).searchParams;
  const redirect = params.get("redirect_uri") || "";
  if (!allowedRedirect(redirect)) return new Response("Unknown redirect address", { status: 400 });
  const challenge = params.get("code_challenge");
  if (!challenge || (!post && params.get("code_challenge_method") !== "S256")) {
    return new Response("PKCE S256 is required", { status: 400 });
  }
  if (!post) return loginPage(params);
  if (!(await samePassword((params.get("password") || "").trim(), env.PASSWORD))) return loginPage(params, "Wrong password.");
  const target = new URL(redirect);
  target.searchParams.set("code", await seal(env, "code", { redirect, challenge }, 120));
  if (params.get("state")) target.searchParams.set("state", params.get("state"));
  return new Response(null, { status: 302, headers: { Location: target.href, "Cache-Control": "no-store" } });
}

async function token(request, env) {
  const p = new URLSearchParams(await request.text());
  let ok = false;
  if (p.get("grant_type") === "authorization_code") {
    const code = await open(env, "code", p.get("code"));
    const digest = b64url(await crypto.subtle.digest("SHA-256", enc.encode(p.get("code_verifier") || "")));
    ok = !!code && code.redirect === p.get("redirect_uri") && code.challenge === digest;
  } else if (p.get("grant_type") === "refresh_token") {
    ok = !!(await open(env, "refresh", p.get("refresh_token")));
  } else {
    return json({ error: "unsupported_grant_type" }, 400);
  }
  if (!ok) return json({ error: "invalid_grant" }, 400);
  return json({
    access_token: await seal(env, "access", {}, HOUR),
    token_type: "Bearer",
    expires_in: HOUR,
    refresh_token: await seal(env, "refresh", {}, 180 * 24 * HOUR),
  });
}

async function register(request) {
  let body;
  try { body = await request.json(); } catch { return json({ error: "invalid_client_metadata" }, 400); }
  const uris = body?.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || !uris.every(allowedRedirect)) {
    return json({ error: "invalid_redirect_uri" }, 400);
  }
  return json({
    client_id: crypto.randomUUID(),
    client_name: String(body.client_name || "Claude"),
    redirect_uris: uris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  }, 201);
}

async function sendTelegram(env, { kind, message } = {}) {
  const text = typeof message === "string" ? message.trim() : "";
  if (!Object.hasOwn(PREFIX, kind) || !text) throw new Error("kind must be done, waiting or info, and message is required");
  if ([...text].length > MAX_LENGTH) throw new Error(`message is longer than ${MAX_LENGTH} characters`);
  let reply;
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: env.CHAT_ID, text: PREFIX[kind] + text }),
      signal: AbortSignal.timeout(15000),
    });
    reply = await res.json();
  } catch {
    throw new Error("Telegram could not be reached"); // the original error may hold the token
  }
  if (!reply.ok) throw new Error(`Telegram refused the message: ${reply.description || "no reason given"}`);
}

async function mcp(request, env) {
  let msg;
  try { msg = await request.json(); } catch { msg = null; }
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } }, 400);
  }
  if (msg.id === undefined) return new Response(null, { status: 202 });
  const result = (r) => json({ jsonrpc: "2.0", id: msg.id, result: r });
  switch (msg.method) {
    case "initialize": {
      const known = ["2025-03-26", "2025-06-18", "2025-11-25"];
      const asked = msg.params?.protocolVersion;
      return result({
        protocolVersion: known.includes(asked) ? asked : known.at(-1),
        capabilities: { tools: {} },
        serverInfo: { name: "telegram-alerts", title: "Telegram alerts", version: "1.0.0" },
      });
    }
    case "ping": return result({});
    case "tools/list": return result({ tools: [TOOL] });
    case "tools/call": {
      if (msg.params?.name !== TOOL.name) break;
      try {
        await sendTelegram(env, msg.params.arguments);
        return result({ content: [{ type: "text", text: "Sent." }] });
      } catch (e) {
        return result({ content: [{ type: "text", text: e.message }], isError: true });
      }
    }
  }
  return json({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Not found" } });
}

// Reads the secrets, without the spaces and line breaks that copying adds.
function readSecrets(env) {
  const secrets = Object.fromEntries(
    ["BOT_TOKEN", "CHAT_ID", "PASSWORD"].map((k) => [k, String(env[k] ?? "").trim()]),
  );
  const problems = Object.keys(secrets).filter((k) => !secrets[k]).map((k) => `${k} is missing`);
  if (secrets.PASSWORD && secrets.PASSWORD.length < MIN_PASSWORD) {
    problems.push(`PASSWORD is shorter than ${MIN_PASSWORD} characters`);
  }
  return { secrets, problems };
}

export default {
  async fetch(request, rawEnv) {
    const { origin, pathname } = new URL(request.url);
    const { secrets: env, problems } = readSecrets(rawEnv);
    if (problems.length) {
      return new Response(
        `Not ready yet: ${problems.join(", ")}.\n` +
        "In Cloudflare, open this Worker > Settings > Variables and Secrets, fix it, and select Deploy.\n",
        { status: 503 },
      );
    }

    if (pathname.startsWith("/.well-known/oauth-protected-resource")) {
      return json({ resource: `${origin}/mcp`, authorization_servers: [origin] });
    }
    if (pathname === "/.well-known/oauth-authorization-server") {
      return json({
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        registration_endpoint: `${origin}/register`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
      });
    }
    if (pathname === "/authorize" && ["GET", "POST"].includes(request.method)) return authorize(request, env);
    if (request.method === "POST" && pathname === "/register") return register(request);
    if (request.method === "POST" && pathname === "/token") return token(request, env);
    if (pathname === "/mcp") {
      const bearer = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      if (!(await open(env, "access", bearer))) {
        return json({ error: "invalid_token" }, 401, {
          "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
        });
      }
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
      return mcp(request, env);
    }
    if (pathname === "/") {
      return new Response(`Ready. Add this address to Claude as a custom connector:\n\n${origin}/mcp\n`);
    }
    return new Response("Not found", { status: 404 });
  },
};

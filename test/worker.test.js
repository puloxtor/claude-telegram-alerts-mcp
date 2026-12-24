import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import worker from "../src/index.js";

const ORIGIN = "https://alerts.example.workers.dev";
const env = { BOT_TOKEN: "123:test\n", CHAT_ID: " 42 ", PASSWORD: "correct horse battery" };
const HOSTED = "https://claude.ai/api/mcp/auth_callback";
const verifier = "v".repeat(50);
const challenge = createHash("sha256").update(verifier).digest("base64url");

let sent, telegramReply;
beforeEach(() => {
  sent = [];
  telegramReply = { ok: true };
  globalThis.fetch = async (url, init) => {
    sent.push({ url, body: JSON.parse(init.body) });
    return Response.json(telegramReply);
  };
});

const call = (path, init, e = env) => worker.fetch(new Request(ORIGIN + path, init), e);
const form = (path, data) => call(path, { method: "POST", body: new URLSearchParams(data) });

async function signIn(redirect_uri = HOSTED, password = env.PASSWORD) {
  return form("/authorize", { redirect_uri, state: "s1", code_challenge: challenge, password });
}
async function tokens(redirect_uri = HOSTED) {
  const code = new URL((await signIn(redirect_uri)).headers.get("location")).searchParams.get("code");
  const res = await form("/token", { grant_type: "authorization_code", code, redirect_uri, code_verifier: verifier });
  assert.equal(res.status, 200);
  return res.json();
}
async function rpc(method, params, token) {
  const access = token ?? (await tokens()).access_token;
  return call("/mcp", {
    method: "POST",
    headers: { Authorization: `Bearer ${access}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}
const alert = async (args) => (await (await rpc("tools/call", { name: "send_telegram_alert", arguments: args })).json()).result;

test("says which secrets are missing or too short", async () => {
  const res = await call("/", {}, { PASSWORD: "short" });
  assert.equal(res.status, 503);
  assert.match(await res.text(), /BOT_TOKEN is missing, CHAT_ID is missing, PASSWORD is shorter/);
});

test("the home page shows the address to add", async () => {
  assert.ok((await (await call("/")).text()).includes(`${ORIGIN}/mcp`));
});

test("an unauthenticated call points to the sign-in metadata", async () => {
  const res = await call("/mcp", { method: "POST", body: "{}" });
  assert.equal(res.status, 401);
  const url = res.headers.get("www-authenticate").match(/resource_metadata="(.+)"/)[1];
  assert.equal((await (await call(new URL(url).pathname)).json()).resource, `${ORIGIN}/mcp`);
});

test("registration accepts Claude and refuses other sites", async () => {
  const reg = (u) => call("/register", { method: "POST", body: JSON.stringify({ redirect_uris: [u] }) });
  assert.equal((await reg(HOSTED)).status, 201);
  assert.equal((await reg("http://localhost:3118/callback")).status, 201);
  assert.equal((await reg("https://evil.example/callback")).status, 400);
});

test("a wrong password or an unknown redirect gives no code", async () => {
  const wrong = await signIn(HOSTED, "nope");
  assert.equal(wrong.status, 403);
  assert.equal(wrong.headers.get("location"), null);
  assert.equal((await signIn("https://evil.example/callback")).status, 400);
});

test("the sign-in page escapes what comes from the address", async () => {
  const q = new URLSearchParams({ redirect_uri: HOSTED, state: '"><script>', code_challenge: challenge, code_challenge_method: "S256" });
  const html = await (await call(`/authorize?${q}`)).text();
  assert.ok(!html.includes("<script>"));
});

test("a code works only with its verifier and redirect", async () => {
  const code = new URL((await signIn()).headers.get("location")).searchParams.get("code");
  const base = { grant_type: "authorization_code", code, redirect_uri: HOSTED, code_verifier: verifier };
  assert.equal((await form("/token", { ...base, code_verifier: "other" })).status, 400);
  assert.equal((await form("/token", { ...base, redirect_uri: "http://localhost:1/callback" })).status, 400);
  assert.equal((await form("/token", base)).status, 200);
});

test("refresh works, and token types can't be swapped", async () => {
  const t = await tokens("http://localhost:3118/callback");
  assert.equal((await form("/token", { grant_type: "refresh_token", refresh_token: t.refresh_token })).status, 200);
  assert.equal((await form("/token", { grant_type: "refresh_token", refresh_token: t.access_token })).status, 400);
  assert.equal((await rpc("ping", {}, t.refresh_token)).status, 401);
});

test("a new password signs clients out", async () => {
  const { access_token } = await tokens();
  const res = await call("/mcp", { method: "POST", headers: { Authorization: `Bearer ${access_token}` }, body: "{}" },
    { ...env, PASSWORD: "another long password" });
  assert.equal(res.status, 401);
});

test("initialize and tools/list answer", async () => {
  const init = await (await rpc("initialize", { protocolVersion: "2025-06-18" })).json();
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.deepEqual((await (await rpc("tools/list")).json()).result.tools.map((t) => t.name), ["send_telegram_alert"]);
});

test("an alert goes to the configured chat only", async () => {
  const r = await alert({ kind: "done", message: "Report is ready", chat_id: "999" });
  assert.ok(!r.isError);
  assert.equal(sent[0].url, "https://api.telegram.org/bot123:test/sendMessage");
  assert.deepEqual(sent[0].body, { chat_id: "42", text: "✅ Done: Report is ready" });
});

test("bad input and Telegram errors are reported without the token", async () => {
  assert.ok((await alert({ kind: "other", message: "x" })).isError);
  assert.ok((await alert({ kind: "info", message: "x".repeat(501) })).isError);
  assert.equal(sent.length, 0);
  telegramReply = { ok: false, description: "Bad Request: chat not found" };
  const r = await alert({ kind: "info", message: "hi" });
  assert.ok(r.isError);
  assert.match(r.content[0].text, /chat not found/);
  globalThis.fetch = async (url) => { throw new Error(`failed ${url}`); };
  assert.ok(!(await alert({ kind: "info", message: "hi" })).content[0].text.includes("123:test"));
});

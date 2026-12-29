// Run with: node --test
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import handler from "../api/chat.js";

process.env.NODE_ENV = "production";
process.env.OPENROUTER_API_KEY = "test-key";

const SITE = "https://ivftube.com";
const ANSWER = { choices: [{ message: { role: "assistant", content: "Hello" } }] };
const BROKEN = Symbol("broken JSON");
const normal = (extra) => ({
  model: "x-ai/grok-4.3",
  messages: [{ role: "system", content: "Be kind." }, { role: "user", content: "Hi" }],
  ...extra,
});

let sent; // what reached "OpenRouter"
beforeEach(() => {
  sent = [];
  globalThis.fetch = async (url, options) => {
    sent.push(JSON.parse(options.body));
    return new Response(JSON.stringify(ANSWER), { headers: { "content-type": "application/json" } });
  };
});

async function call({ method = "POST", origin = SITE, body = normal() } = {}) {
  const res = {
    statusCode: 200, headers: {}, body: undefined,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(c) { this.statusCode = c; return this; },
    json(o) { this.body = o; return this; },
    send(t) { this.body = JSON.parse(t); return this; },
    end() { return this; },
  };
  // Like Vercel, parse the body only when the handler asks for it.
  const req = { method, headers: origin ? { origin } : {}, get body() { return body === BROKEN ? JSON.parse("{") : body; } };
  await handler(req, res);
  return res;
}

async function refused(options, status) {
  const res = await call(options);
  assert.equal(res.statusCode, status);
  assert.equal(typeof res.body.error, "string"); // the calculators print it
  assert.equal(sent.length, 0, "nothing may reach OpenRouter");
}

test("a calculator request is answered in the same shape as before", async () => {
  const res = await call();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, ANSWER);
  assert.equal(res.headers["access-control-allow-origin"], SITE);
  assert.deepEqual(sent, [{ ...normal(), max_tokens: 4000 }]);
});

test("every address the site is served from is accepted", async () => {
  for (const origin of [SITE, "https://www.ivftube.com", "http://ivftube.com", "https://shyamfertility.github.io"]) {
    const res = await call({ origin });
    assert.equal(res.statusCode, 200, origin);
    assert.equal(res.headers["access-control-allow-origin"], origin);
  }
});

test("a missing or foreign Origin is refused", async () => {
  for (const origin of ["", "null", "https://example.com", "https://ivftube.com.example.com", "http://localhost:3000"]) {
    await refused({ origin }, 403);
  }
});

test("a foreign site gets no permission to read answers", async () => {
  const res = await call({ method: "OPTIONS", origin: "https://example.com" });
  assert.equal(res.headers["access-control-allow-origin"], undefined);
});

test("a model the site does not use is refused", async () => {
  for (const model of ["openai/gpt-5", "x-ai/grok-4.3:online", "", undefined, ["x-ai/grok-4.3"], "__proto__"]) {
    await refused({ body: normal({ model }) }, 400);
  }
});

test("the retired model name still gets an answer from its replacement", async () => {
  assert.equal((await call({ body: normal({ model: "x-ai/grok-4-fast" }) })).statusCode, 200);
  assert.equal(sent[0].model, "x-ai/grok-4.3");
});

test("oversized requests are refused, the largest allowed ones are not", async () => {
  const many = (n, length = 1) => Array.from({ length: n }, () => ({ role: "user", content: "x".repeat(length) }));
  await refused({ body: normal({ messages: many(31) }) }, 413);
  await refused({ body: normal({ messages: many(1, 20001) }) }, 413);
  await refused({ body: normal({ messages: many(2, 10001) }) }, 413);
  assert.equal((await call({ body: normal({ messages: many(30) }) })).statusCode, 200);
  assert.equal((await call({ body: normal({ messages: many(2, 10000) }) })).statusCode, 200);
});

test("output tokens can be lowered but not raised", async () => {
  for (const [asked, got] of [[100, 100], [999999, 4000], [-1, 4000], ["999999", 4000]]) {
    await call({ body: normal({ max_tokens: asked }) });
    assert.equal(sent.at(-1).max_tokens, got);
  }
});

test("other options that cost money are dropped", async () => {
  const messages = [{ role: "user", content: "Hi", extra: 1 }];
  await call({ body: normal({ messages, models: ["openai/gpt-5"], plugins: [{ id: "web" }], n: 50, max_completion_tokens: 1e6 }) });
  assert.deepEqual(sent, [{ model: "x-ai/grok-4.3", messages: [{ role: "user", content: "Hi" }], max_tokens: 4000 }]);
});

test("broken requests are refused", async () => {
  for (const body of [BROKEN, null, "text", {}, normal({ messages: [] }), normal({ messages: "Hi" }), normal({ messages: [null] }),
    normal({ messages: [{ role: "tool", content: "Hi" }] }), normal({ messages: [{ role: "user", content: [{ type: "image_url" }] }] })]) {
    await refused({ body }, 400);
  }
});

test("OpenRouter's own errors are passed on", async () => {
  globalThis.fetch = async () => new Response('{"error":{"code":402}}', { status: 402 });
  const res = await call();
  assert.equal(res.statusCode, 402);
  assert.deepEqual(res.body, { error: { code: 402 } });
});

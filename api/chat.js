// /api/chat.js
//
// Public proxy between the ivftube.com calculators and OpenRouter. Anyone can
// call it, so it only forwards requests that look like the site's own. The
// per-IP rate limit is a Vercel Firewall rule, not code: see README.md.

const PROD_ORIGINS = new Set([
  "https://shyamfertility.github.io",
  "https://ivftube.com",
  // The www certificate is not valid, so www visitors end up on the plain http
  // address, which GitHub Pages serves without redirecting to https.
  "https://www.ivftube.com",
  "http://ivftube.com",
]);

const DEV_ORIGINS = new Set([
  "http://localhost:8000",
  "http://localhost:3000",
  "http://localhost:5173",
  "http://127.0.0.1:8000",
  "http://127.0.0.1:3000",
  "http://127.0.0.1:5173",
]);

// Model name a page may send -> model name OpenRouter is asked for.
const MODELS = new Map([
  ["x-ai/grok-4.3", "x-ai/grok-4.3"],
  // Retired by OpenRouter (it answers 404), but published pages still send it.
  ["x-ai/grok-4-fast", "x-ai/grok-4.3"],
]);

const ROLES = new Set(["system", "user", "assistant"]);

// The calculators send 2 messages and about 2,000 characters. The homepage sends
// the whole conversation again with every question: 30 messages is 14 questions.
const MAX_MESSAGES = 30;
const MAX_INPUT_CHARS = 20000;
// Counts the model's hidden reasoning too. Real readings use 650 to 1,350.
const MAX_OUTPUT_TOKENS = 4000;

function isAllowedOrigin(origin) {
  return PROD_ORIGINS.has(origin) || (process.env.NODE_ENV !== "production" && DEV_ORIGINS.has(origin));
}

function setCors(res, origin) {
  if (isAllowedOrigin(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS, GET");
  res.setHeader("Access-Control-Allow-Headers", "content-type, authorization, x-client-token");
  res.setHeader("Access-Control-Max-Age", "86400");
  res.setHeader("Vary", "Origin");
}

// Returns { request } with only the fields OpenRouter should see, or
// { status, error }. The calculators show `error` to the visitor as it is.
function checkBody(body) {
  if (!body || typeof body !== "object") return { status: 400, error: "The request must be JSON." };

  const model = MODELS.get(body.model);
  if (!model) return { status: 400, error: "This AI model is not available here." };

  const { messages } = body;
  if (!Array.isArray(messages) || messages.length === 0) return { status: 400, error: "The request has no messages." };
  if (messages.length > MAX_MESSAGES) return { status: 413, error: "This conversation is too long." };

  let chars = 0;
  for (const m of messages) {
    if (!m || !ROLES.has(m.role) || typeof m.content !== "string") {
      return { status: 400, error: "Every message needs a role and text." };
    }
    chars += m.content.length;
  }
  if (chars > MAX_INPUT_CHARS) return { status: 413, error: "This request is too long." };

  const asked = Number.isInteger(body.max_tokens) && body.max_tokens > 0 ? body.max_tokens : MAX_OUTPUT_TOKENS;
  return {
    request: {
      model,
      messages: messages.map(({ role, content }) => ({ role, content })),
      max_tokens: Math.min(asked, MAX_OUTPUT_TOKENS),
    },
  };
}

function readBody(req) {
  try {
    return req.body; // Vercel parses it here, and throws if the JSON is broken
  } catch {
    return null;
  }
}

export default async function handler(req, res) {
  const origin = req.headers.origin || "";
  setCors(res, origin);

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  // Nice response if you open the URL in a browser
  if (req.method === "GET") {
    return res.status(200).json({ ok: true, message: "Use POST /api/chat" });
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  // Only a speed bump: anything but a browser can send any Origin it likes.
  if (!isAllowedOrigin(origin)) {
    return res.status(403).json({ error: "This service only answers ivftube.com." });
  }

  const { request, status, error } = checkBody(readBody(req));
  if (error) return res.status(status).json({ error });

  try {
    const upstream = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        // ✅ FIXED: proper template string, no weird spaces
        "Authorization": `Bearer ${process.env.OPENROUTER_API_KEY}`,
        "Content-Type": "application/json",
        // OpenRouter recommends these for rate-limiting/attribution
        "HTTP-Referer": process.env.PUBLIC_BASE_URL || "https://ivftube.com",
        "X-Title": "IVFTube OpenRouter Proxy",
      },
      body: JSON.stringify(request),
    });

    const text = await upstream.text(); // pass through whatever OpenRouter returns
    res.status(upstream.status);
    res.setHeader("Content-Type", upstream.headers.get("content-type") || "application/json");
    return res.send(text);
  } catch (err) {
    console.error("Proxy error:", err);
    return res.status(500).json({ error: "proxy_failed", message: err?.message || "Unknown error" });
  }
}

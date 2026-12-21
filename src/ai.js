// Stands in for claude.ai's page capabilities so the same app runs on its own:
// "sample" asks Claude through the Anthropic API with the user's own key.
import Anthropic from "@anthropic-ai/sdk";

const MODEL = "claude-opus-5-6";
const KEY = "rt.apikey";
const getKey = () => { try { return localStorage.getItem(KEY) || ""; } catch { return ""; } };

let client = null, clientKey = "";
function api() {
  const k = getKey();
  if (!k) throw { code: "no_key", message: "Add your Claude API key in Settings." };
  if (!client || clientKey !== k) {
    // The key stays on this phone and is sent only to api.anthropic.com.
    client = new Anthropic({ apiKey: k, dangerouslyAllowBrowser: true });
    clientKey = k;
  }
  return client;
}

const b64 = blob => new Promise((ok, no) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(",")[1]);
  r.onerror = () => no(r.error);
  r.readAsDataURL(blob);
});

function mapError(e) {
  if (e && e.code) return e;
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError)
    return { code: "bad_key", message: "Your API key was rejected. Check it in Settings." };
  if (e instanceof Anthropic.RateLimitError) return { code: "rate_limited", message: "Too many requests. Wait a minute." };
  if (e instanceof Anthropic.BadRequestError && /credit balance/i.test(e.message || ""))
    return { code: "no_credit", message: "Your Claude Console account is out of credit." };
  if (e instanceof Anthropic.APIConnectionError) return { code: "offline", message: "No connection to Claude. Check your internet." };
  if (e instanceof Anthropic.APIError) return { code: "api", message: `Claude API error ${e.status ?? ""}`.trim() };
  return { code: "unknown", message: String(e?.message || e) };
}

function lastText(msg) {
  const t = msg.content.filter(b => b.type === "text");
  return t.length ? t[t.length - 1].text : "";
}
function checkStop(msg) {
  if (msg.stop_reason === "refusal") throw { code: "refused", message: "Claude declined this request." };
  if (msg.stop_reason === "schema_enforcement_failed") throw { code: "schema", message: "Claude's answer didn't come out in the expected shape. Try again." };
  if (msg.stop_reason === "max_tokens") throw { code: "too_long", message: "Claude's answer was cut off. Try again." };
}

const RECEIPT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["merchant", "date", "total", "currency", "category", "items", "confidence", "note"],
  properties: {
    merchant: { type: "string" },
    date: { type: "string" },
    total: { type: "number" },
    currency: { type: "string" },
    category: { type: "string" },
    items: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["name", "price"],
        properties: { name: { type: "string" }, price: { type: "number" } },
      },
    },
    confidence: { type: "string", enum: ["high", "medium", "low"] },
    note: { type: "string" },
  },
};

const ADVICE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "tips", "sources"],
  properties: {
    summary: { type: "string" },
    tips: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["title", "detail", "saving", "basis"],
        properties: { title: { type: "string" }, detail: { type: "string" }, saving: { type: "number" }, basis: { type: "string" } },
      },
    },
    sources: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["title", "url", "quote"],
        properties: { title: { type: "string" }, url: { type: "string" }, quote: { type: "string" } },
      },
    },
  },
};

// Pull the JSON object out of a free-text answer (used when web search is on).
function jsonFrom(text) {
  const s = text.indexOf("{"), e = text.lastIndexOf("}");
  if (s < 0 || e <= s) throw { code: "schema", message: "Claude's answer didn't come out in the expected shape. Try again." };
  return JSON.parse(text.slice(s, e + 1));
}

async function run(prompt, opts = {}) {
  const c = api();
  const content = [];
  for (const img of opts.images || [])
    content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: await b64(img) } });
  content.push({ type: "text", text: prompt });
  const isReceipt = !!(opts.images && opts.images.length);
  const base = {
    model: MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
  };
  try {
    if (!opts.webSearch) {
      const msg = await c.beta.messages.create({
        ...base,
        output_config: { effort: "medium", format: { type: "json_schema", schema: isReceipt ? RECEIPT_SCHEMA : ADVICE_SCHEMA } },
        messages: [{ role: "user", content }],
      });
      checkStop(msg);
      return JSON.parse(lastText(msg));
    }
    // Web search: Claude may pause a long search turn; continue it a few times.
    let messages = [{ role: "user", content }], msg;
    const sources = [];
    for (let i = 0; i < 4; i++) {
      msg = await c.beta.messages.create({
        ...base,
        output_config: { effort: "medium" },
        tools: [{ type: "web_search_20260318", name: "web_search", max_uses: 6 }],
        messages,
      });
      for (const b of msg.content)
        if (b.type === "web_search_tool_result" && Array.isArray(b.content))
          for (const r of b.content) if (r.url) sources.push({ title: r.title || r.url, url: r.url, quote: "" });
      if (msg.stop_reason !== "pause_turn") break;
      messages = [...messages, { role: "assistant", content: msg.content }];
    }
    checkStop(msg);
    const out = jsonFrom(lastText(msg));
    if (!Array.isArray(out.sources) || !out.sources.length) out.sources = sources.slice(0, 8);
    return out;
  } catch (e) {
    throw mapError(e);
  }
}

const sample = Object.freeze(Object.assign((p, o) => run(p, o).then(v => ({ text: JSON.stringify(v), truncated: false })), {
  json: run,
  limits: async () => ({ images: true, webSearch: true }),
}));

window.RT = { getKey, setKey: k => { try { k ? localStorage.setItem(KEY, k) : localStorage.removeItem(KEY); } catch {} client = null; }, MODEL };
window.claude = { use: async name => (name === "sample" ? sample : null) };

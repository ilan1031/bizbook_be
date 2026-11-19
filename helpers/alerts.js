// Tells the people running BizBooks when something breaks: a Slack, Discord or
// Teams style incoming-webhook address in ALERT_WEBHOOK_URL gets a short message
// for server errors (5xx), failed scheduled jobs and crashes. Nothing about a
// customer is sent: only what failed and where (method, path, error text), with
// anything that looks like a token removed. The same problem is reported at most
// once every 10 minutes, so an outage doesn't flood the channel.
const WINDOW_MS = 10 * 60 * 1000;
const seen = new Map();

const scrub = (text) =>
  String(text ?? "")
    .replace(/eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, "[token]")
    .replace(/\b(token|sig|exp|otp|code|password|api_key|secret)=[^&\s]+/gi, "$1=[redacted]")
    .replace(/mongodb(\+srv)?:\/\/[^\s"']+/gi, "[database address]")
    .slice(0, 500);

const post = async (url, text) => {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, content: text }), signal: AbortSignal.timeout(5000) });
  return res.ok;
};

// kind: "server-error" | "job-failed" | "crash"; what: short text; error: optional.
const notify = (kind, what, error, now = Date.now()) => {
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url || !/^https:\/\//.test(url)) return false;
  const message = scrub(`${what}${error ? ` - ${error.message || error}` : ""}`);
  const key = `${kind}:${message}`;
  if (now - (seen.get(key) || 0) < WINDOW_MS) return false;
  seen.set(key, now);
  if (seen.size > 500) for (const [k, t] of seen) if (now - t > WINDOW_MS) seen.delete(k);
  const env = process.env.NODE_ENV || "development";
  post(url, `[BizBooks ${env}] ${kind}: ${message}`).catch(() => {});
  return true;
};

module.exports = { notify, scrub };

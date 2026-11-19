const test = require("node:test");
const assert = require("node:assert/strict");
const { notify, scrub } = require("../../helpers/alerts");

test("alerts do nothing unless an https address is set", () => {
  delete process.env.ALERT_WEBHOOK_URL;
  assert.equal(notify("server-error", "x"), false);
  process.env.ALERT_WEBHOOK_URL = "http://insecure.example.com/hook";
  assert.equal(notify("server-error", "x"), false);
  delete process.env.ALERT_WEBHOOK_URL;
});

test("the same problem is reported once in ten minutes, and secrets are removed", async () => {
  const sent = [];
  const realFetch = global.fetch;
  global.fetch = async (url, opts) => { sent.push(JSON.parse(opts.body).text); return { ok: true }; };
  process.env.ALERT_WEBHOOK_URL = "https://hooks.example.com/abc";
  try {
    const t0 = 1_000_000_000_000;
    assert.equal(notify("job-failed", "Job A failed", new Error("boom"), t0), true);
    assert.equal(notify("job-failed", "Job A failed", new Error("boom"), t0 + 60_000), false);
    assert.equal(notify("job-failed", "Job A failed", new Error("boom"), t0 + 11 * 60_000), true);
    notify("crash", "Bad", new Error("mongodb+srv://user:secret@cluster.example.net/db token=abc123 eyJhbGciOi.eyJ1c2VySWQi.sig"), t0);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(sent.length, 3);
    assert.ok(!sent.join(" ").includes("secret@") && !sent.join(" ").includes("abc123") && !sent.join(" ").includes("eyJhbGci"));
    assert.ok(scrub("GET /x?token=zzz&a=1").includes("token=[redacted]"));
  } finally {
    global.fetch = realFetch;
    delete process.env.ALERT_WEBHOOK_URL;
  }
});

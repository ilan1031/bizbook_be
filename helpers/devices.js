// Approved devices. A device is recognised by an id the browser keeps and sends
// as the X-Device-Id header, not by its IP address: an address can change from
// one request to the next (IPv4/IPv6, a proxy, a mobile network), which used to
// sign people out straight after they signed in. Entries saved before this
// existed have no id; they are matched by address once and then adopt the id.
// A request with no id (an old client, a script) falls back to the address.
const { getClientIp } = require("./rbac");

const DEVICE_RE = /^[A-Za-z0-9-]{16,64}$/;

const deviceIdOf = (req) => {
  const v = String(req.headers?.["x-device-id"] || "").trim();
  return DEVICE_RE.test(v) ? v : "";
};

// The approved entry for this request, or undefined.
const findDevice = (user, req) => {
  const list = user.allowed_ips || [];
  const id = deviceIdOf(req);
  if (id) {
    return list.find((e) => e.device_id === id) || list.find((e) => !e.device_id && e.ip === getClientIp(req));
  }
  return list.find((e) => e.ip === getClientIp(req));
};

// A new entry for this request's device.
const newDevice = (req) => ({
  ip: getClientIp(req),
  device_id: deviceIdOf(req) || undefined,
  user_agent: String(req.headers["user-agent"] || "").slice(0, 200),
});

// A device not used for this long no longer counts towards the limit. A sign-in
// lasts 10 days, so a device still in use has always signed in more recently.
const STALE_DAYS = 30;
const activeEntries = (list, now = Date.now()) =>
  (list || []).filter((e) => {
    const t = new Date(e.last_login_at || e.added_at || 0).getTime();
    return !t || now - t < STALE_DAYS * 86400000;
  });

// A browser that has lost its id (site data cleared, a private window) is, when
// the account is at its limit, the same device as the one entry saved from the
// same address and the same browser. Exactly one such entry: with two (identical
// computers in one office) nothing is guessed. The entry takes the new id.
const reclaim = (user, req) => {
  const id = deviceIdOf(req);
  const ua = String(req.headers?.["user-agent"] || "").slice(0, 200);
  if (!id || !ua) return undefined;
  const ip = getClientIp(req);
  const same = (user.allowed_ips || []).filter((e) => e.ip === ip && e.user_agent === ua);
  if (same.length !== 1) return undefined;
  same[0].device_id = id;
  return same[0];
};

module.exports = { deviceIdOf, findDevice, newDevice, activeEntries, reclaim, STALE_DAYS };

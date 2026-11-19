// A value the caller sent that the database can't use (an id that isn't an id, a
// number field holding text) is the caller's mistake: a 400, not a server error.
// Many handlers catch every error and answer 500, so this works from underneath:
// the database layer notes such an error against the request in progress, and if
// the handler then answers 5xx, the answer becomes a 400 that says which value.
const { AsyncLocalStorage } = require("node:async_hooks");
const mongoose = require("mongoose");

const store = new AsyncLocalStorage();
const OPS = ["find", "findOne", "findOneAndUpdate", "findOneAndDelete", "findOneAndReplace", "updateOne", "updateMany", "replaceOne", "deleteOne", "deleteMany", "countDocuments", "estimatedDocumentCount", "distinct", "save", "validate", "insertMany"];

const note = (err) => {
  const ctx = store.getStore();
  if (ctx && err && (err.name === "CastError" || err.name === "ValidationError") && !ctx.problem) {
    const path = err.name === "CastError" ? err.path : Object.keys(err.errors || {})[0];
    ctx.problem = { path: String(path || "value").replace(/[^\w.]/g, "").slice(0, 60) };
  }
};

// Registered before the models are loaded, so it reaches every schema.
const plugin = (schema) => {
  for (const op of OPS) {
    schema.post(op, function (err, _res, next) {
      note(err);
      next(err);
    });
  }
};
let installed = false;
const install = () => {
  if (installed) return;
  installed = true;
  mongoose.plugin(plugin);
};

const middleware = (req, res, next) => {
  const ctx = { problem: null };
  const send = res.send.bind(res);
  // Every JSON answer goes through send().
  res.send = (body) => {
    if (ctx.problem && res.statusCode >= 500 && !res.headersSent) {
      const message = `The value of "${ctx.problem.path}" isn't in the right format.`;
      ctx.problem = null;
      res.statusCode = 400;
      res.type("json");
      return send(JSON.stringify({ status: false, success: false, message }));
    }
    if (res.statusCode >= 500) require("../helpers/alerts").notify("server-error", `${req.method} ${String(req.originalUrl || "").split("?")[0]} answered ${res.statusCode}`);
    return send(body);
  };
  store.run(ctx, next);
};

module.exports = { install, middleware };

// The browser's copy of the field rules (frontend src/utils/fieldRules.ts) must be
// the one generated from helpers/fieldRules.js, so the two never disagree.
// Skipped when the frontend is not checked out beside the backend.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const target = path.join(__dirname, "../../../bizbooks-frontend/src/utils/fieldRules.ts");
const source = path.join(__dirname, "../../helpers/fieldRules.js");

const generate = () => {
  const src = fs.readFileSync(source, "utf8");
  const body = src
    .replace(/^module\.exports = \{([^}]*)\};\s*$/m, (_, names) => `export { ${names.trim()} };`)
    .replace("// One rule set for every input field in BizBooks.", "// GENERATED from bizbooks-backend/helpers/fieldRules.js by scripts/sync-field-rules.js. Edit that file, not this one.\n// One rule set for every input field in BizBooks.");
  return `// @ts-nocheck\n${body}`;
};
const norm = (s) => s.replace(/\r\n/g, "\n");

test("the frontend copy of the field rules is up to date", { skip: !fs.existsSync(target) && "frontend not checked out here" }, () => {
  assert.equal(norm(fs.readFileSync(target, "utf8")), norm(generate()), "run: node scripts/sync-field-rules.js");
});

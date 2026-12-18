const fs = require("fs");
const os = require("os");
const path = require("path");

const tmpDir = fs.mkdtempSync(`${os.tmpdir()}/markdown-`);
process.on("exit", () => fs.rmSync(tmpDir, { recursive: true, force: true }));

process.env.CSRF_SECRET = "test-csrf-secret-0123456789abcdef";
process.env.SESSION_SECRET = "test-session-secret-0123456789abcdef";
process.env.ADMIN_USERNAME = "admin";
process.env.ADMIN_PASSWORD = "pw";
process.env.DB_PATH = `${tmpDir}/db.sqlite`;
for (const name of [
  "DISPLAY_TIME_ZONE",
  "TRUST_PROXY",
  "NODE_ENV",
  "ADMIN_ALLOWED_IPS",
]) {
  process.env[name] = "";
}
process.env.TRUST_PROXY = "1";
process.env.ADMIN_ALLOWED_IPS = "127.0.0.1, ::1";

const { db } = require("../../db");

const ready = db.migrate.latest({
  directory: path.join(__dirname, "../../db/migrations"),
});

module.exports = { ready, tmpDir };

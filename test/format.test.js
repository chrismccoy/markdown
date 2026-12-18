process.env.TZ = "America/Toronto";

const { ready } = require("./helpers/setup");
const { test, before, after } = require("node:test");
const assert = require("node:assert");
const { timeLeft, dateTime, formatSize } = require("../lib/format");
const { db } = require("../db");

before(() => ready);
after(() => db.destroy());

test("timeLeft covers never, expired and each unit", () => {
  const inFuture = (seconds) => timeLeft(Date.now() + seconds * 1000 + 500);
  assert.strictEqual(timeLeft(null), "never");
  assert.strictEqual(timeLeft(Date.now() - 1000), "expired");
  assert.strictEqual(inFuture(30), "31 seconds");
  assert.strictEqual(inFuture(60), "1 minute");
  assert.strictEqual(inFuture(2 * 3600), "2 hours");
  assert.strictEqual(inFuture(7 * 86400), "7 days");
  assert.strictEqual(inFuture(2 * 365 * 86400), "2.0 years");
});

test("timeLeft accepts a Date", () => {
  assert.strictEqual(timeLeft(new Date(Date.now() - 1000)), "expired");
  assert.strictEqual(
    timeLeft(new Date(Date.now() + 7 * 86400 * 1000 + 500)),
    "7 days",
  );
});

test("dateTime shows a dash when missing", () => {
  assert.strictEqual(dateTime(null), "—");
  assert.match(
    dateTime(new Date(Date.UTC(2030, 0, 1, 12))),
    /^1\/1\/2030, 7:00:00\sAM$/,
  );
});

test("formatSize has an MB step", () => {
  assert.strictEqual(formatSize(0), "0 B");
  assert.strictEqual(formatSize(500), "500 B");
  assert.strictEqual(formatSize(18400), "18.4 KB");
  assert.strictEqual(formatSize(1500000), "1.50 MB");
});

test("formatSize of multibyte content counts bytes", () => {
  assert.strictEqual(formatSize(Buffer.byteLength("é".repeat(1000))), "2.0 KB");
});

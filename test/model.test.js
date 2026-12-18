const { ready } = require("./helpers/setup");
const { test, before, beforeEach, after } = require("node:test");
const assert = require("node:assert");
const { db } = require("../db");
const createMarkdown = require("../models/markdown");

before(() => ready);
beforeEach(() => db("markdowns").del());
after(() => db.destroy());

const FUTURE = new Date(Date.now() + 86400 * 1000).toISOString();

const insert = async ({
  key,
  content = "x",
  created_at,
  expires_at = FUTURE,
}) => {
  const [id] = await db("markdowns").insert({
    key,
    uuid: key,
    content,
    expires_at,
    ...(created_at && { created_at }),
  });
  return id;
};

test("list orders newest first and paginates", async () => {
  await insert({ key: "a", created_at: "2026-01-01 00:00:00" });
  await insert({ key: "c", created_at: "2026-01-03 00:00:00" });
  await insert({ key: "b", created_at: "2026-01-02 00:00:00" });
  const { markdowns, total, totalPages } = await createMarkdown.list(1, 2);
  assert.strictEqual(total, 3);
  assert.strictEqual(totalPages, 2);
  assert.deepStrictEqual(
    markdowns.map((m) => m.created_at),
    ["2026-01-03 00:00:00", "2026-01-02 00:00:00"],
  );
  const page2 = await createMarkdown.list(2, 2);
  assert.deepStrictEqual(
    page2.markdowns.map((m) => m.key),
    ["a"],
  );
});

test("list breaks created_at ties by id desc", async () => {
  await insert({ key: "first", created_at: "2026-01-01 00:00:00" });
  await insert({ key: "second", created_at: "2026-01-01 00:00:00" });
  const { markdowns } = await createMarkdown.list(1, 20);
  assert.deepStrictEqual(
    markdowns.map((m) => m.key),
    ["second", "first"],
  );
});

test("created_at is parsed as UTC", async () => {
  await insert({ key: "tz", created_at: "2026-10-23 15:43:47" });
  const [row] = (await createMarkdown.list(1, 20)).markdowns;
  assert.strictEqual(row.createdAt.toISOString(), "2026-10-23T15:43:47.000Z");
});

test("a Markdown object builds its page and raw URLs from its key", () => {
  const md = createMarkdown({ content: "x", key: "abc_DEF-1234" });
  assert.strictEqual(md.url, "/md/abc_DEF-1234.md");
  assert.strictEqual(md.rawUrl, "/md/raw/abc_DEF-1234.md");
});

test("list rows carry sizeBytes, url, lineCount and isExpired", async () => {
  await insert({ key: "big", content: "é".repeat(1000) });
  await insert({
    key: "old",
    content: "a\nb\nc",
    expires_at: new Date(Date.now() - 1000).toISOString(),
  });
  const rows = Object.fromEntries(
    (await createMarkdown.list(1, 20)).markdowns.map((m) => [m.key, m]),
  );
  assert.strictEqual(rows.big.sizeBytes, 2000);
  assert.strictEqual(rows.big.url, "/md/big.md");
  assert.strictEqual(rows.big.rawUrl, "/md/raw/big.md");
  assert.strictEqual(rows.old.lineCount, 3);
  assert.strictEqual(rows.old.isExpired, true);
  assert.strictEqual(rows.big.isExpired, false);
});

test("countAll counts every row", async () => {
  await insert({ key: "a" });
  await insert({ key: "b" });
  assert.strictEqual(await createMarkdown.countAll(), 2);
});

test("deleteById removes the row; missing id is a no-op", async () => {
  const id = await insert({ key: "gone" });
  await createMarkdown.deleteById(id);
  assert.strictEqual(await createMarkdown.findByKey("gone"), null);
  await createMarkdown.deleteById(id);
});

test("list rejects non-positive page or perPage", async () => {
  await assert.rejects(() => createMarkdown.list(0, 20), RangeError);
  await assert.rejects(() => createMarkdown.list(1, 0), RangeError);
});

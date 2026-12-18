const { test, before, after } = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { spawnSync } = require("child_process");
const request = require("supertest");
const { ready } = require("./helpers/setup");
const app = require("../server");
const { db } = require("../db");
const createMarkdown = require("../models/markdown");

before(() => ready);
after(() => db.destroy());

const create = (content) =>
  request(app).post("/md/create").type("form").send({ content });

const keyOf = (res) => res.headers.location.slice("/md/".length, -".md".length);

test("GET / renders the new page", async () => {
  const res = await request(app).get("/");
  assert.strictEqual(res.status, 200);
});

test("public pages send Referrer-Policy same-origin", async () => {
  const home = await request(app).get("/");
  assert.strictEqual(home.headers["referrer-policy"], "same-origin");
  const made = await create("# Hi\n");
  const page = await request(app).get(`/md/${keyOf(made)}.md`);
  assert.strictEqual(page.headers["referrer-policy"], "same-origin");
});

test("POST /md/create works without csrf or session", async () => {
  const res = await request(app)
    .post("/md/create")
    .type("form")
    .send({ content: "# Hi\n" });
  assert.strictEqual(res.status, 302);
  assert.match(res.headers.location, /^\/md\/[\w-]{12}\.md$/);
  assert.ok(
    !(res.headers["set-cookie"] ?? []).some((c) =>
      c.startsWith("markdown.sid="),
    ),
  );
  const key = keyOf(res);
  assert.strictEqual((await request(app).get(`/md/${key}.md`)).status, 200);
  const raw = await request(app).get(`/md/raw/${key}.md`);
  assert.strictEqual(raw.status, 200);
  assert.match(raw.headers["content-type"], /^text\/plain/);
  assert.strictEqual(raw.text, "# Hi\n");
});

test("create with a matching Origin succeeds", async () => {
  const res = await request(app)
    .post("/md/create")
    .set("Host", "paste.example")
    .set("Origin", "https://paste.example")
    .type("form")
    .send({ content: "# Hi\n" });
  assert.strictEqual(res.status, 302);
});

test("create with a foreign Origin is refused", async () => {
  const before = (await createMarkdown.list(1, 1)).total;
  const res = await request(app)
    .post("/md/create")
    .set("Origin", "https://evil.example")
    .type("form")
    .send({ content: "# Hi\n" });
  assert.strictEqual(res.status, 403);
  assert.strictEqual((await createMarkdown.list(1, 1)).total, before);
});

test("blank content redirects home", async () => {
  const res = await request(app)
    .post("/md/create")
    .type("form")
    .send({ content: "   " });
  assert.strictEqual(res.status, 302);
  assert.strictEqual(res.headers.location, "/");
});

test("unknown key -> existing 404 page", async () => {
  const res = await request(app).get("/md/doesnotexist.md");
  assert.strictEqual(res.status, 404);
  assert.ok(res.text.includes("Not Found"));
});

test("old page URL 301s to the .md URL", async () => {
  const key = keyOf(await create("# Hi\n"));
  const res = await request(app).get(`/md/${key}`);
  assert.strictEqual(res.status, 301);
  assert.strictEqual(res.headers.location, `/md/${key}.md`);
});

test("old raw URL 301s to the .md raw URL", async () => {
  const key = keyOf(await create("# Hi\n"));
  const res = await request(app).get(`/md/${key}/raw`);
  assert.strictEqual(res.status, 301);
  assert.strictEqual(res.headers.location, `/md/raw/${key}.md`);
});

test("paste URLs send X-Robots-Tag noindex, nofollow", async () => {
  const key = keyOf(await create("[spam](https://example.com)\n"));
  for (const url of [
    `/md/${key}.md`,
    `/md/raw/${key}.md`,
    `/md/${key}`,
    `/md/${key}/raw`,
    "/md/doesnotexist.md",
  ]) {
    const res = await request(app).get(url);
    assert.strictEqual(res.headers["x-robots-tag"], "noindex, nofollow", url);
  }
});

test("show page has a robots noindex meta tag", async () => {
  const key = keyOf(await create("# Hi\n"));
  const page = await request(app).get(`/md/${key}.md`);
  assert.ok(
    page.text.includes('<meta name="robots" content="noindex, nofollow">'),
  );
});

test("home page stays indexable", async () => {
  const res = await request(app).get("/");
  assert.strictEqual(res.headers["x-robots-tag"], undefined);
  assert.doesNotMatch(res.text, /name="robots"/);
});

test("error pages carry the robots noindex meta tag", async () => {
  for (const url of ["/md/doesnotexist.md", "/nope"]) {
    const res = await request(app).get(url);
    assert.strictEqual(res.status, 404, url);
    assert.ok(res.text.includes('<meta name="robots" content="noindex">'), url);
  }
});

test("show page links to the .md raw URL", async () => {
  const key = keyOf(await create("# Hi\n"));
  const page = await request(app).get(`/md/${key}.md`);
  assert.ok(page.text.includes(`href="/md/raw/${key}.md"`));
});

test("unknown keys 404 on new and old URLs", async () => {
  for (const url of [
    "/md/doesnotexist.md",
    "/md/raw/doesnotexist.md",
    "/md/doesnotexist",
    "/md/doesnotexist/raw",
    "/md/raw",
    "/md/raw.md",
  ]) {
    const res = await request(app).get(url);
    assert.strictEqual(res.status, 404, url);
  }
});

test("hybrid /md/<key>.md/raw is a 404", async () => {
  const key = keyOf(await create("# Hi\n"));
  assert.strictEqual((await request(app).get(`/md/${key}.md/raw`)).status, 404);
});

test("expired paste 404s on old URLs instead of redirecting", async () => {
  const md = createMarkdown({ content: "x" });
  await md.save();
  await db("markdowns")
    .where("id", md.id)
    .update({ expires_at: new Date(Date.now() - 1000).toISOString() });
  for (const url of [`/md/${md.key}`, `/md/${md.key}/raw`]) {
    const res = await request(app).get(url);
    assert.strictEqual(res.status, 404, url);
    assert.strictEqual(res.headers.location, undefined, url);
  }
});

test("config refuses to load without ADMIN_PASSWORD", () => {
  const r = spawnSync(process.execPath, ["-e", "require('./config')"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, ADMIN_PASSWORD: "" },
  });
  assert.notStrictEqual(r.status, 0);
  assert.match(String(r.stderr), /ADMIN_PASSWORD/);
});

const loadConfig = (env) =>
  spawnSync(process.execPath, ["-e", "require('./config')"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, ...env },
  });

test("config refuses secrets shorter than 32 characters", () => {
  for (const name of ["SESSION_SECRET", "CSRF_SECRET"]) {
    const r = loadConfig({ [name]: "x".repeat(31) });
    assert.notStrictEqual(r.status, 0, name);
    assert.match(
      String(r.stderr),
      new RegExp(`${name} must be at least 32 characters`),
    );
  }
});

test("config accepts 32-character secrets", () => {
  const r = loadConfig({
    SESSION_SECRET: "s".repeat(32),
    CSRF_SECRET: "c".repeat(32),
  });
  assert.strictEqual(r.status, 0, String(r.stderr));
});

const MAX_CONTENT_BYTES = 100_000;

const rawOf = async (res) =>
  (await request(app).get(`/md/raw/${keyOf(res)}.md`)).text;

test("near-limit markdown whose encoded body exceeds 100kb is saved", async () => {
  const line = "## Heading with `code`, (parens) & spaces #tag\n";
  const content = line.repeat(Math.floor(95_000 / line.length));
  assert.ok(new URLSearchParams({ content }).toString().length > 102_400);
  const res = await create(content);
  assert.strictEqual(res.status, 302);
  assert.strictEqual(await rawOf(res), content);
});

test("content exactly at the limit is saved, even when worst case to encode", async () => {
  const res = await create("#".repeat(MAX_CONTENT_BYTES));
  assert.strictEqual(res.status, 302);
});

test("CRLF line breaks from the browser do not count toward the limit", async () => {
  const content = "a\r\n".repeat(MAX_CONTENT_BYTES / 2);
  assert.strictEqual(
    Buffer.byteLength(content.replace(/\r\n/g, "\n")),
    MAX_CONTENT_BYTES,
  );
  const res = await create(content);
  assert.strictEqual(res.status, 302);
});

test("content over the limit -> 413 page, not 500", async () => {
  const res = await create("a".repeat(MAX_CONTENT_BYTES + 1));
  assert.strictEqual(res.status, 413);
  assert.match(res.text, /too large/i);
});

test("request body over the parser limit -> 413 page, not 500", async () => {
  const res = await create("#".repeat(MAX_CONTENT_BYTES * 4));
  assert.strictEqual(res.status, 413);
  assert.match(res.text, /too large/i);
});

test("upload page uses the server's size limit", async () => {
  const res = await request(app).get("/");
  assert.match(res.text, new RegExp(`const MAX_SIZE = ${MAX_CONTENT_BYTES};`));
});

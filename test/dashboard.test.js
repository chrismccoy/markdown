const { ready } = require("./helpers/setup");
const { test, before, beforeEach, after } = require("node:test");
const assert = require("node:assert");
const request = require("supertest");
const app = require("../server");
const { db } = require("../db");
const createMarkdown = require("../models/markdown");
const { PER_PAGE } = require("../config");
const { csrfFrom, login } = require("./helpers/admin");

let agent;
let token;

before(async () => {
  await ready;
  agent = request.agent(app);
  await login(agent);
  token = await csrfFrom(agent, "/admin");
});
beforeEach(() => db("markdowns").del());
after(() => db.destroy());

const create = async (content = "# Hello\n") => {
  const md = createMarkdown({ content });
  await md.save();
  return md;
};

test("admin lists and deletes", async () => {
  const md = await create();
  const list = await agent.get("/admin");
  assert.strictEqual(list.status, 200);
  assert.ok(list.text.includes("Markdowns"));
  assert.ok(list.text.includes(md.key));
  assert.ok(list.text.includes(`href="/md/${md.key}.md"`));
  assert.match(list.text, /id="markdownCount"[^>]*>\s*1 total/);

  const del = await agent
    .delete(`/admin/markdowns/${md.id}`)
    .set("x-csrf-token", token);
  assert.strictEqual(del.status, 204);

  const gone = await agent.get(`/md/${md.key}.md`);
  assert.strictEqual(gone.status, 404);
});

test("admin delete rejects a bad id with a JSON error", async () => {
  const res = await agent
    .delete("/admin/markdowns/abc")
    .set("x-csrf-token", token);
  assert.strictEqual(res.status, 400);
  assert.deepStrictEqual(res.body, { error: "Invalid ID" });
});

test("admin delete without csrf token -> 403", async () => {
  const md = await create();
  const res = await agent.delete(`/admin/markdowns/${md.id}`);
  assert.strictEqual(res.status, 403);
  assert.ok(await createMarkdown.findByKey(md.key));
});

test("delete without a session -> 401 JSON", async () => {
  const anon = request.agent(app);
  const t = await csrfFrom(anon, "/admin/login");
  const res = await anon
    .delete("/admin/markdowns/1")
    .set("x-csrf-token", t)
    .set("Accept", "application/json");
  assert.strictEqual(res.status, 401);
  assert.ok(res.body.error);
});

test("delete with unsafe or missing id", async () => {
  const big = await agent
    .delete("/admin/markdowns/99999999999999999999")
    .set("x-csrf-token", token);
  assert.strictEqual(big.status, 400);
  assert.deepStrictEqual(big.body, { error: "Invalid ID" });
  const gone = await agent
    .delete("/admin/markdowns/987654")
    .set("x-csrf-token", token);
  assert.strictEqual(gone.status, 204);
});

test("empty dashboard shows empty state", async () => {
  const res = await agent.get("/admin");
  assert.strictEqual(res.status, 200);
  assert.ok(res.text.includes("No markdown yet."));
  assert.ok(!res.text.includes("data-markdown-table"));
});

test("expired row is listed in red", async () => {
  await db("markdowns").insert({
    key: "oldone",
    uuid: "oldone",
    content: "x",
    expires_at: new Date(Date.now() - 1000).toISOString(),
  });
  const res = await agent.get("/admin");
  assert.ok(res.text.includes("oldone"));
  assert.match(res.text, /text-red-400">\s*expired/);
});

test("admin pagination uses pretty URLs", async () => {
  for (let i = 0; i < PER_PAGE + 1; i++) await create(`# ${i}\n`);

  const p1 = await agent.get("/admin");
  assert.strictEqual(p1.status, 200);
  assert.ok(p1.text.includes('href="/admin/page/2"'));

  const p2 = await agent.get("/admin/page/2");
  assert.strictEqual(p2.status, 200);
  assert.ok(p2.text.includes("Page 2 of 2"));
  assert.ok(p2.text.includes('href="/admin"'));
  assert.ok(!p2.text.includes("?page="));

  const one = await agent.get("/admin/page/1");
  assert.strictEqual(one.status, 301);
  assert.strictEqual(one.headers.location, "/admin");

  const legacy = await agent.get("/admin?page=2");
  assert.strictEqual(legacy.status, 200);
  assert.ok(legacy.text.includes("Page 1 of 2"));

  for (const bad of ["0", "abc", "02", "99"]) {
    const res = await agent.get(`/admin/page/${bad}`);
    assert.strictEqual(res.status, 404, bad);
  }

  const anon = await request(app).get("/admin/page/2");
  assert.strictEqual(anon.status, 302);
  assert.strictEqual(anon.headers.location, "/admin/login");
});

test("trash all deletes every markdown on every page", async () => {
  for (let i = 0; i < PER_PAGE + 1; i++) await create(`# ${i}\n`);
  const page = await agent.get("/admin");
  assert.match(page.text, /id="trashAllBtn"/);

  const res = await agent.delete("/admin/markdowns").set("x-csrf-token", token);
  assert.strictEqual(res.status, 204);
  assert.strictEqual(await createMarkdown.countAll(), 0);
});

test("trash all needs csrf and a session", async () => {
  await create();
  const noCsrf = await agent.delete("/admin/markdowns");
  assert.strictEqual(noCsrf.status, 403);

  const anon = request.agent(app);
  const t = await csrfFrom(anon, "/admin/login");
  const noSession = await anon
    .delete("/admin/markdowns")
    .set("x-csrf-token", t)
    .set("Accept", "application/json");
  assert.strictEqual(noSession.status, 401);
  assert.strictEqual(await createMarkdown.countAll(), 1);
});

test("trash all button is hidden when there is nothing to delete", async () => {
  const res = await agent.get("/admin");
  assert.ok(!res.text.includes('id="trashAllBtn"'));
});

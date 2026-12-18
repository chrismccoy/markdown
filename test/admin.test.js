const { ready } = require("./helpers/setup");
const { test, before, after } = require("node:test");
const assert = require("node:assert");
const request = require("supertest");
const app = require("../server");
const { db } = require("../db");
const { csrfFrom, login } = require("./helpers/admin");

before(() => ready);
after(() => db.destroy());

test("admin requires login", async () => {
  const res = await request(app).get("/admin");
  assert.strictEqual(res.status, 302);
  assert.strictEqual(res.headers.location, "/admin/login");
});

test("HEAD /admin without session redirects", async () => {
  const res = await request(app).head("/admin");
  assert.strictEqual(res.status, 302);
});

test("login page renders with csrf field", async () => {
  const res = await request(app).get("/admin/login");
  assert.strictEqual(res.status, 200);
  assert.ok(res.text.includes("Admin Login"));
  assert.match(res.text, /name="_csrf" value="[^"]+"/);
});

test("wrong password -> 401 with message", async () => {
  const res = await login(request.agent(app), { password: "nope" });
  assert.strictEqual(res.status, 401);
  assert.ok(res.text.includes("Invalid username or password."));
});

test("login without csrf -> 403", async () => {
  const res = await request(app)
    .post("/admin/login")
    .type("form")
    .send({ username: "admin", password: "pw" });
  assert.strictEqual(res.status, 403);
});

test("login sets markdown.sid; login then logout", async () => {
  const a = request.agent(app);
  const res = await login(a);
  assert.strictEqual(res.status, 302);
  assert.strictEqual(res.headers.location, "/admin");
  assert.ok(
    res.headers["set-cookie"].some((c) => c.startsWith("markdown.sid=")),
  );
  assert.strictEqual((await a.get("/admin/login")).headers.location, "/admin");
  const t = await csrfFrom(a, "/admin");
  const out = await a.post("/admin/logout").type("form").send({ _csrf: t });
  assert.strictEqual(out.status, 302);
  assert.strictEqual(out.headers.location, "/admin/login");
  assert.strictEqual((await a.get("/admin")).status, 302);
});

test("logout without session -> 401", async () => {
  const a = request.agent(app);
  const t = await csrfFrom(a, "/admin/login");
  const res = await a.post("/admin/logout").type("form").send({ _csrf: t });
  assert.strictEqual(res.status, 401);
});

test("unknown admin path -> admin 404 page, JSON when asked", async () => {
  const html = await request(app).get("/admin/nope");
  assert.strictEqual(html.status, 404);
  assert.ok(
    html.text.includes(
      "The markdown you're looking for doesn't exist or has expired.",
    ),
  );
  const json = await request(app)
    .get("/admin/nope")
    .set("Accept", "application/json");
  assert.strictEqual(json.status, 404);
  assert.ok(json.body.error);
});

test("admin pages get the strict CSP; public pages get the nonce CSP", async () => {
  const adminRes = await request(app).get("/admin/login");
  const adminCsp = adminRes.headers["content-security-policy"];
  assert.match(adminCsp, /script-src 'self'(;|$)/);
  assert.doesNotMatch(adminCsp, /nonce-/);
  const pub = await request(app).get("/");
  assert.match(
    pub.headers["content-security-policy"],
    /script-src 'self' 'nonce-[^']+'/,
  );
});

const assertNoindex = (res, label) => {
  assert.strictEqual(res.headers["cache-control"], "no-store", label);
  assert.strictEqual(res.headers["x-robots-tag"], "noindex", label);
};

test("admin responses send no-store and noindex", async () => {
  assertNoindex(await request(app).get("/admin"), "GET /admin");
  assertNoindex(await request(app).get("/admin/nope"), "GET /admin/nope");
  assertNoindex(
    await request(app).post("/admin/login").type("form").send({}),
    "POST /admin/login without csrf",
  );
  assertNoindex(
    await login(request.agent(app), { password: "nope" }),
    "failed login",
  );
  const a = request.agent(app);
  assertNoindex(await login(a), "login");
  assertNoindex(await a.get("/admin"), "dashboard");
  assertNoindex(await a.get("/admin/page/999"), "dashboard 404");
});

test("admin pages carry the robots noindex meta tag", async () => {
  const a = request.agent(app);
  const pages = {
    login: await a.get("/admin/login"),
    "failed login": await login(request.agent(app), { password: "nope" }),
    "admin 404": await a.get("/admin/nope"),
  };
  await login(a);
  pages.dashboard = await a.get("/admin");
  for (const [label, res] of Object.entries(pages)) {
    assert.ok(
      res.text.includes('<meta name="robots" content="noindex">'),
      label,
    );
  }
});

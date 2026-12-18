const { ready } = require("./helpers/setup");
const { test, before, after } = require("node:test");
const assert = require("node:assert");
const request = require("supertest");
const app = require("../server");
const { db } = require("../db");
const { csrfFrom } = require("./helpers/admin");

before(() => ready);
after(() => db.destroy());

test("11th login attempt -> 429 with Retry-After", async () => {
  const a = request.agent(app);
  const t = await csrfFrom(a, "/admin/login");
  let res;
  for (let i = 0; i < 11; i++) {
    res = await a
      .post("/admin/login")
      .type("form")
      .send({ username: "x", password: "x", _csrf: t });
    if (i < 10) assert.strictEqual(res.status, 401, `attempt ${i + 1}`);
  }
  assert.strictEqual(res.status, 429);
  assert.strictEqual(res.headers["retry-after"], "900");
});

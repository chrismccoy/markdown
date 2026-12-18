const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { ready } = require("./helpers/setup");
const { test, before, after } = require("node:test");
const assert = require("node:assert");
const request = require("supertest");
const { JSDOM, VirtualConsole } = require("jsdom");
const app = require("../server");
const { db } = require("../db");
const createMarkdown = require("../models/markdown");
const { login, csrfFrom } = require("./helpers/admin");

const ROOT = path.join(__dirname, "..");
const ADMIN_JS = fs.readFileSync(
  path.join(ROOT, "public", "js", "admin.js"),
  "utf8",
);
const MARKED_JS = fs.readFileSync(
  path.join(ROOT, "node_modules", "marked", "lib", "marked.umd.js"),
  "utf8",
);
const PURIFY_JS = fs.readFileSync(
  path.join(ROOT, "node_modules", "dompurify", "dist", "purify.min.js"),
  "utf8",
);

const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

const cookieFrom = (res, name) =>
  (res.headers["set-cookie"] ?? [])
    .find((c) => c.startsWith(`${name}=`))
    ?.split(";")[0];

const scriptSrcOf = (csp) =>
  csp
    .split(";")
    .map((d) => d.trim())
    .find((d) => d.startsWith("script-src "));

const runNode = (code, { cwd = ROOT, env = {} } = {}) =>
  spawnSync(process.execPath, ["-e", code], {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      ADMIN_USERNAME: "a",
      ADMIN_PASSWORD: "b",
      SESSION_SECRET: "s".repeat(32),
      CSRF_SECRET: "c".repeat(32),
      NODE_ENV: "",
      TRUST_PROXY: "",
      ADMIN_ALLOWED_IPS: "",
      DB_PATH: "",
      DISPLAY_TIME_ZONE: "",
      PORT: "",
      IP_ADDRESS: "",
      ...env,
    },
  });

before(() => ready);
after(() => db.destroy());

test("#6 background deletes never cause an unhandled rejection", async () => {
  const seen = [];
  const onRejection = (err) => seen.push(err);
  process.on("unhandledRejection", onRejection);
  const { deleteExpired, findByKey } = createMarkdown;
  const { error } = console;
  console.error = () => {};
  try {
    createMarkdown.deleteExpired = async () => {
      throw new Error("cleanup failed");
    };
    const created = await request(app)
      .post("/md/create")
      .type("form")
      .send({ content: "# x" });
    assert.strictEqual(created.status, 302);

    createMarkdown.findByKey = async () => ({
      isExpired: true,
      destroy: async () => {
        throw new Error("destroy failed");
      },
    });
    const shown = await request(app).get("/md/whatever");
    assert.strictEqual(shown.status, 404);
    await wait(50);
  } finally {
    createMarkdown.deleteExpired = deleteExpired;
    createMarkdown.findByKey = findByKey;
    console.error = error;
    process.off("unhandledRejection", onRejection);
  }
  assert.deepStrictEqual(
    seen.map((e) => e.message),
    [],
  );
});

test("#1 paste HTML is sanitized before it reaches the page", async () => {
  const md = createMarkdown({
    content: '<img src="x" onerror="window.__xss = 1">\n\n# Title\n',
  });
  await md.save();
  const res = await request(app).get(`/md/${md.key}.md`);
  assert.strictEqual(res.status, 200);

  const dom = new JSDOM(res.text, {
    runScripts: "outside-only",
    url: "http://localhost/",
  });
  dom.window.eval(MARKED_JS);
  dom.window.eval(PURIFY_JS);
  for (const script of dom.window.document.querySelectorAll(
    "script:not([src])",
  )) {
    dom.window.eval(script.textContent);
  }
  const output = dom.window.document.getElementById("md-output");
  assert.ok(output.querySelector("h1"), "markdown still renders");
  assert.strictEqual(output.querySelector("[onerror]"), null);
});

test("paste links render with rel nofollow ugc", async () => {
  const md = createMarkdown({
    content:
      '[spam](https://example.com) and <a href="https://example.org" rel="follow">raw</a>\n',
  });
  await md.save();
  const res = await request(app).get(`/md/${md.key}.md`);

  const dom = new JSDOM(res.text, {
    runScripts: "outside-only",
    url: "http://localhost/",
  });
  dom.window.eval(MARKED_JS);
  dom.window.eval(PURIFY_JS);
  for (const script of dom.window.document.querySelectorAll(
    "script:not([src])",
  )) {
    dom.window.eval(script.textContent);
  }
  const links = dom.window.document.querySelectorAll("#md-output a");
  assert.strictEqual(links.length, 2);
  for (const a of links)
    assert.strictEqual(
      a.getAttribute("rel"),
      "nofollow ugc noopener noreferrer",
    );
});

test("#1 public pages send a CSP whose script-src needs a nonce", async () => {
  const md = createMarkdown({ content: "x" });
  await md.save();
  for (const url of ["/", `/md/${md.key}.md`]) {
    const res = await request(app).get(url);
    const csp = res.headers["content-security-policy"];
    assert.ok(csp, `CSP on ${url}`);
    const scriptSrc = scriptSrcOf(csp);
    assert.ok(!scriptSrc.includes("'unsafe-inline'"), scriptSrc);
    const nonce = /'nonce-([^']+)'/.exec(scriptSrc)?.[1];
    assert.ok(nonce, scriptSrc);
    const inline = [...res.text.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>/g)];
    assert.ok(inline.length > 0);
    for (const [, attrs] of inline)
      assert.ok(attrs.includes(`nonce="${nonce}"`), attrs);
  }
});

test("#2 the markdown libraries are served locally, not from a CDN", async () => {
  const md = createMarkdown({ content: "# x" });
  await md.save();
  const page = await request(app).get(`/md/${md.key}.md`);
  assert.ok(!page.text.includes("cdn.jsdelivr.net"));
  for (const file of ["/vendor/marked.umd.js", "/vendor/purify.min.js"]) {
    assert.ok(page.text.includes(`src="${file}"`), file);
    const res = await request(app).get(file);
    assert.strictEqual(res.status, 200, file);
    assert.match(res.headers["content-type"], /javascript/);
  }
});

test("#3 public responses carry security headers", async () => {
  const md = createMarkdown({ content: "# x" });
  await md.save();
  for (const url of ["/", `/md/${md.key}.md`, `/md/raw/${md.key}.md`]) {
    const res = await request(app).get(url);
    assert.strictEqual(res.headers["x-content-type-options"], "nosniff", url);
    assert.match(
      res.headers["content-security-policy"] ?? "",
      /frame-ancestors 'self'/,
      url,
    );
  }
});

test("#4 a CSRF token from another session is rejected", async () => {
  const md = createMarkdown({ content: "keep me" });
  await md.save();

  const anon = await request(app).get("/admin/login");
  const anonCsrf = cookieFrom(anon, "__markdown-csrf");
  const anonToken = /name="_csrf" value="([^"]+)"/.exec(anon.text)[1];

  const agent = request.agent(app);
  const loggedIn = await login(agent);
  const sid = cookieFrom(loggedIn, "markdown.sid");
  assert.ok(sid && anonCsrf);

  const forged = await request(app)
    .delete(`/admin/markdowns/${md.id}`)
    .set("Cookie", `${sid}; ${anonCsrf}`)
    .set("x-csrf-token", anonToken)
    .set("Accept", "application/json");
  assert.strictEqual(forged.status, 403);
  assert.ok(await createMarkdown.findByKey(md.key));

  const token = await csrfFrom(agent, "/admin");
  const own = await agent
    .delete(`/admin/markdowns/${md.id}`)
    .set("x-csrf-token", token);
  assert.strictEqual(own.status, 204);
});

test("#5 production without TRUST_PROXY warns at startup", () => {
  const unset = runNode("require('./config')", {
    env: { NODE_ENV: "production" },
  });
  assert.strictEqual(unset.status, 0, unset.stderr);
  assert.match(unset.stderr, /TRUST_PROXY/);

  const set = runNode("require('./config')", {
    env: { NODE_ENV: "production", TRUST_PROXY: "0" },
  });
  assert.strictEqual(set.status, 0, set.stderr);
  assert.doesNotMatch(set.stderr, /TRUST_PROXY/);
});

test("#7 raw view of a missing paste does not throw after the 404", async () => {
  const logged = [];
  const { error } = console;
  console.error = (...args) => logged.push(args.join(" "));
  try {
    const res = await request(app).get("/md/raw/does-not-exist.md");
    assert.strictEqual(res.status, 404);
    await wait(20);
  } finally {
    console.error = error;
  }
  assert.deepStrictEqual(logged, []);
});

test("#8 admin sessions are stored in the database and expire", async () => {
  const agent = request.agent(app);
  const res = await login(agent);
  const setCookie = (res.headers["set-cookie"] ?? []).find((c) =>
    c.startsWith("markdown.sid="),
  );
  assert.match(setCookie, /Expires=/);
  const [{ n }] = await db("sessions").count("* as n");
  assert.ok(Number(n) >= 1);
  assert.strictEqual((await agent.get("/admin")).status, 200);
});

test("#9 POST /md/create rejects a missing or repeated content field with 400", async () => {
  const missing = await request(app)
    .post("/md/create")
    .type("form")
    .send("other=1");
  assert.strictEqual(missing.status, 400);
  const repeated = await request(app)
    .post("/md/create")
    .type("form")
    .send("content=a&content=b");
  assert.strictEqual(repeated.status, 400);
});

test("#10 a dashboard page number beyond safe integers is a 404", async () => {
  const agent = request.agent(app);
  await login(agent);
  const res = await agent.get("/admin/page/99999999999999999999");
  assert.strictEqual(res.status, 404);
});

test("#11 the app and the Knex CLI resolve DB_PATH against the project root", () => {
  const code = `
    const c = require(${JSON.stringify(path.join(ROOT, "config"))});
    const k = require(${JSON.stringify(path.join(ROOT, "knexfile"))});
    console.log(JSON.stringify([c.DB_PATH, k.connection.filename]));`;
  const out = runNode(code, {
    cwd: os.tmpdir(),
    env: { DB_PATH: "rel.sqlite" },
  });
  assert.strictEqual(out.status, 0, out.stderr);
  const expected = path.join(ROOT, "rel.sqlite");
  assert.deepStrictEqual(JSON.parse(out.stdout), [expected, expected]);
});

test("#12 ttlText labels times over a year in years", () => {
  const YEAR = 365 * 24 * 60 * 60 * 1000;
  const md = createMarkdown({
    content: "x",
    expires_at: new Date(Date.now() + 2 * YEAR + 60_000),
  });
  assert.match(md.ttlText, /^2 years$/);
});

test("#13 kbSize counts UTF-8 bytes", () => {
  const md = createMarkdown({ content: "é".repeat(1000) });
  assert.strictEqual(md.kbSize, 2);
});

test("#14 an empty dashboard has no page 2", async () => {
  await createMarkdown.deleteAll();
  const agent = request.agent(app);
  await login(agent);
  assert.strictEqual((await agent.get("/admin")).status, 200);
  assert.strictEqual((await agent.get("/admin/page/2")).status, 404);
});

const loadDashboard = async (url, fetchStub) => {
  await createMarkdown.deleteAll();
  await createMarkdown({ content: "# one\n" }).save();
  await createMarkdown({ content: "# two\n" }).save();
  const agent = request.agent(app);
  await login(agent);
  const html = (await agent.get("/admin")).text;
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (err) => errors.push(err));
  const dom = new JSDOM(html, {
    runScripts: "outside-only",
    url,
    virtualConsole,
  });
  dom.window.fetch = async (u, init) => fetchStub(u, init);
  return { window: dom.window, doc: dom.window.document, errors };
};

const clickTwice = async (btn) => {
  btn.click();
  btn.click();
  await wait(250);
};

test("#15 emptying a later page goes to the previous page, not the empty state", async () => {
  const { window, doc, errors } = await loadDashboard(
    "http://localhost/admin/page/2",
    async () => ({ ok: true, status: 204 }),
  );
  doc.getElementById("markdownCount").textContent = "25 total";
  window.eval(ADMIN_JS);
  for (const btn of [...doc.querySelectorAll(".delete-btn")])
    await clickTwice(btn);
  assert.ok(
    doc.querySelector("[data-markdown-table]"),
    "table not replaced by the empty state",
  );
  assert.ok(
    errors.some((e) => /navigation/i.test(e.message)),
    "navigated away",
  );
});

test("#15 a failed delete restores the button's hover style", async () => {
  const { window, doc } = await loadDashboard(
    "http://localhost/admin",
    async () => ({ ok: false, status: 500 }),
  );
  window.eval(ADMIN_JS);
  const btn = doc.querySelector(".delete-btn");
  await clickTwice(btn);
  assert.strictEqual(btn.textContent, "Error");
  assert.ok(btn.classList.contains("hover:bg-red-500/10"));
  assert.ok(!btn.classList.contains("bg-red-500/10"));
});

test("#15 a successful delete removes the button's own row", async () => {
  const { window, doc } = await loadDashboard(
    "http://localhost/admin",
    async () => ({ ok: true, status: 204 }),
  );
  window.eval(ADMIN_JS);
  const btn = doc.querySelector(".delete-btn");
  const row = btn.closest("tr");
  row.removeAttribute("data-row-id");
  await clickTwice(btn);
  assert.notStrictEqual(btn.textContent, "Error");
  assert.ok(!row.isConnected);
});

test("#16 .env.example lists every variable config.js reads", () => {
  const config = fs.readFileSync(path.join(ROOT, "config.js"), "utf8");
  const example = fs.readFileSync(path.join(ROOT, ".env.example"), "utf8");
  const names = new Set(
    [...config.matchAll(/\("([A-Z][A-Z0-9_]+)"/g)].map((m) => m[1]),
  );
  names.add("NODE_ENV");
  for (const name of names)
    assert.match(example, new RegExp(`^#? ?${name}=`, "m"), name);
});

test("#17 the unused expired() helper is gone", () => {
  assert.strictEqual(createMarkdown.expired, undefined);
});

test("#18 save() retries with a new key when the key is taken", async () => {
  await db("markdowns").insert({
    content: "x",
    uuid: "takenkey0001",
    key: "takenkey0001",
    expires_at: new Date().toISOString(),
  });
  const keys = ["takenkey0001", "freshkey0001"];
  const { generateKey } = createMarkdown;
  let calls = 0;
  createMarkdown.generateKey = () => {
    calls++;
    return keys.shift();
  };
  try {
    const md = createMarkdown({ content: "y" });
    await md.save();
    assert.strictEqual(calls, 2);
    assert.strictEqual(md.key, "freshkey0001");
  } finally {
    createMarkdown.generateKey = generateKey;
  }
});

const { test, before, after } = require("node:test");
const assert = require("node:assert");
const net = require("net");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const { adminAllowList, guardPaths } = require("../middleware/adminAllowList");
const { ready, tmpDir } = require("./helpers/setup");
const { db } = require("../db");
const createMarkdown = require("../models/markdown");

const ROOT = path.join(__dirname, "..");
const SERVER = path.join(ROOT, "server.js");

const LOGIN = "/admin/login";
const ADMIN_PATHS = [
  ["GET", "/admin", false],
  ["GET", "/admin/page/2", false],
  ["POST", "/admin/login", false],
  ["POST", "/admin/logout", false],
  ["DELETE", "/admin/markdowns", true],
  ["DELETE", "/admin/markdowns/1", true],
  ["GET", "/css/admin.css", false],
  ["GET", "/js/admin.js", false],
];

before(() => ready);
after(() => db.destroy());

const freePort = () =>
  new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

const childEnv = (port, env) => ({
  ...process.env,
  ADMIN_USERNAME: "admin",
  ADMIN_PASSWORD: "pw",
  SESSION_SECRET: "s".repeat(32),
  CSRF_SECRET: "c".repeat(32),
  DB_PATH: `${tmpDir}/db.sqlite`,
  PORT: String(port),
  IP_ADDRESS: "127.0.0.1",
  NODE_ENV: "",
  ADMIN_ALLOWED_IPS: "",
  TRUST_PROXY: "",
  ...env,
});

const loadConfig = (env) => {
  const result = spawnSync(
    process.execPath,
    [
      "-e",
      "process.stdout.write(JSON.stringify(require('./config').ADMIN_ALLOWED_IPS))",
    ],
    { cwd: ROOT, encoding: "utf8", env: childEnv(0, env) },
  );
  return result;
};

const configList = (env) => {
  const result = loadConfig(env);
  assert.strictEqual(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};

const startApp = async (env) => {
  const port = await freePort();
  const child = spawn(process.execPath, [SERVER], {
    env: childEnv(port, env),
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d));
  const exited = new Promise((resolve) =>
    child.on("exit", (code) => resolve(code)),
  );
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15_000;
  for (;;) {
    const code = await Promise.race([
      exited,
      new Promise((r) => setTimeout(() => r("tick"), 100)),
    ]);
    if (code !== "tick")
      throw new Error(`server exited early (${code}): ${stderr}`);
    try {
      await fetch(`${base}/`);
      break;
    } catch {
      if (Date.now() > deadline) throw new Error("server did not start");
    }
  }
  const send = (method, url, { xff, json = false, headers = {}, body } = {}) =>
    fetch(base + url, {
      method,
      redirect: "manual",
      headers: {
        ...(xff === undefined ? {} : { "X-Forwarded-For": xff }),
        ...(json ? { Accept: "application/json" } : {}),
        ...headers,
      },
      body,
    });
  const raw = (rawPath) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        { host: "127.0.0.1", port, method: "GET", path: rawPath },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (d) => (body += d));
          res.on("end", () => resolve({ status: res.statusCode, body }));
        },
      );
      req.on("error", reject);
      req.end();
    });
  const post = (urlPath, body) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          method: "POST",
          path: urlPath,
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "Content-Length": Buffer.byteLength(body),
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  const stop = async () => {
    child.kill("SIGKILL");
    await exited;
  };
  return { send, raw, post, stop, stderr: () => stderr };
};

const runWithApp = async (env, fn) => {
  const app = await startApp(env);
  try {
    return await fn(app);
  } finally {
    await app.stop();
  }
};

const withApp = (env, fn) => () => runWithApp(env, fn);

const startFailure = async (env) => {
  const port = await freePort();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SERVER], {
      env: childEnv(port, env),
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d));
    const killer = setTimeout(() => child.kill("SIGKILL"), 15_000);
    child.on("exit", (code) => {
      clearTimeout(killer);
      resolve({ code, stderr });
    });
  });
};

const hasLoginForm = (html) =>
  /name="password"|name="username"|Admin Login/.test(html);
const ADMIN_JS_MARKER = /delete-btn/;
const ADMIN_CSS_MARKER = /tailwindcss|\.bg-panel/;

test("C1: list unset gives an empty list", () => {
  assert.deepStrictEqual(configList({}), []);
});

test("C2: entries are trimmed and blanks dropped", () => {
  assert.deepStrictEqual(
    configList({
      TRUST_PROXY: "1",
      ADMIN_ALLOWED_IPS: " 203.0.113.4 ,, 198.51.100.7,",
    }),
    ["203.0.113.4", "198.51.100.7"],
  );
});

test("C3: IPv6 is lowercased", () => {
  assert.deepStrictEqual(
    configList({ TRUST_PROXY: "1", ADMIN_ALLOWED_IPS: "2001:DB8::1" }),
    ["2001:db8::1"],
  );
});

test("C4: IPv4-mapped IPv6 is stored as IPv4", () => {
  assert.deepStrictEqual(
    configList({ TRUST_PROXY: "1", ADMIN_ALLOWED_IPS: "::ffff:203.0.113.4" }),
    ["203.0.113.4"],
  );
});

test("C5: CIDR entries are masked to their network", () => {
  assert.deepStrictEqual(
    configList({
      TRUST_PROXY: "1",
      ADMIN_ALLOWED_IPS: "192.168.1.77/24, 2001:db8::/32",
    }),
    ["192.168.1.0/24", "2001:db8::/32"],
  );
});

test("C6: bad entries fail configuration naming ADMIN_ALLOWED_IPS", () => {
  for (const bad of ["203.0.113.4, nonsense", "192.168.1.0/33"]) {
    const result = loadConfig({ TRUST_PROXY: "1", ADMIN_ALLOWED_IPS: bad });
    assert.notStrictEqual(result.status, 0, bad);
    assert.match(result.stderr, /ADMIN_ALLOWED_IPS/, bad);
  }
});

test("C6: a bad entry stops the server at startup", async () => {
  const { code, stderr } = await startFailure({
    TRUST_PROXY: "1",
    ADMIN_ALLOWED_IPS: "203.0.113.4, nonsense",
  });
  assert.notStrictEqual(code, 0);
  assert.match(stderr, /ADMIN_ALLOWED_IPS/);
});

test("C7: a list without TRUST_PROXY fails configuration", () => {
  for (const trust of ["", "0"]) {
    const result = loadConfig({
      TRUST_PROXY: trust,
      ADMIN_ALLOWED_IPS: "203.0.113.4",
    });
    assert.notStrictEqual(result.status, 0, trust);
    assert.match(result.stderr, /ADMIN_ALLOWED_IPS/);
    assert.match(result.stderr, /TRUST_PROXY/);
  }
});

test("C7: a list without TRUST_PROXY stops the server at startup", async () => {
  const { code, stderr } = await startFailure({
    ADMIN_ALLOWED_IPS: "203.0.113.4",
  });
  assert.notStrictEqual(code, 0);
  assert.match(stderr, /ADMIN_ALLOWED_IPS/);
  assert.match(stderr, /TRUST_PROXY/);
});

test("C8: TRUST_PROXY with no list is fine", () => {
  assert.deepStrictEqual(configList({ TRUST_PROXY: "1" }), []);
});

test("R5: a list of only separators means no restriction and needs no proxy", async () => {
  assert.deepStrictEqual(configList({ ADMIN_ALLOWED_IPS: " , ," }), []);
  await runWithApp(
    { ADMIN_ALLOWED_IPS: " , ,", TRUST_PROXY: "0" },
    async ({ send }) => {
      assert.strictEqual((await send("GET", LOGIN)).status, 200);
    },
  );
});

test(
  "A1: list unset leaves the login open",
  withApp({}, async ({ send }) => {
    const res = await send("GET", LOGIN);
    assert.strictEqual(res.status, 200);
    assert.match(await res.text(), /name="password"/);
  }),
);

test(
  "A2: the direct address is allowed when listed",
  withApp(
    { ADMIN_ALLOWED_IPS: "203.0.113.4, 127.0.0.1", TRUST_PROXY: "1" },
    async ({ send }) => {
      assert.strictEqual((await send("GET", LOGIN)).status, 200);
    },
  ),
);

test(
  "A3: a mapped IPv4 address matches its IPv4 entry",
  withApp(
    { ADMIN_ALLOWED_IPS: "198.51.100.7", TRUST_PROXY: "1" },
    async ({ send }) => {
      assert.strictEqual(
        (await send("GET", LOGIN, { xff: "::ffff:198.51.100.7" })).status,
        200,
      );
    },
  ),
);

test(
  "A4: loopback range allows the local address",
  withApp(
    { ADMIN_ALLOWED_IPS: "127.0.0.0/8", TRUST_PROXY: "1" },
    async ({ send }) => {
      assert.strictEqual((await send("GET", LOGIN)).status, 200);
    },
  ),
);

test(
  "A5: a range that excludes the address is refused",
  withApp(
    { ADMIN_ALLOWED_IPS: "10.0.0.0/8", TRUST_PROXY: "1" },
    async ({ send }) => {
      assert.strictEqual((await send("GET", LOGIN)).status, 403);
    },
  ),
);

test(
  "A6: IPv4 range edges",
  withApp(
    { ADMIN_ALLOWED_IPS: "203.0.113.0/24", TRUST_PROXY: "1" },
    async ({ send }) => {
      assert.strictEqual(
        (await send("GET", LOGIN, { xff: "203.0.113.99" })).status,
        200,
      );
      assert.strictEqual(
        (await send("GET", LOGIN, { xff: "203.0.114.1" })).status,
        403,
      );
    },
  ),
);

test(
  "A7: IPv6 range edges",
  withApp(
    { ADMIN_ALLOWED_IPS: "2001:db8::/32", TRUST_PROXY: "1" },
    async ({ send }) => {
      assert.strictEqual(
        (await send("GET", LOGIN, { xff: "2001:db8:5::9" })).status,
        200,
      );
      assert.strictEqual(
        (await send("GET", LOGIN, { xff: "2001:db9::9" })).status,
        403,
      );
    },
  ),
);

test(
  "A8: single address and range together",
  withApp(
    { ADMIN_ALLOWED_IPS: "198.51.100.7, 203.0.113.0/24", TRUST_PROXY: "1" },
    async ({ send }) => {
      assert.strictEqual(
        (await send("GET", LOGIN, { xff: "198.51.100.7" })).status,
        200,
      );
      assert.strictEqual(
        (await send("GET", LOGIN, { xff: "203.0.113.8" })).status,
        200,
      );
      assert.strictEqual(
        (await send("GET", LOGIN, { xff: "198.51.100.8" })).status,
        403,
      );
    },
  ),
);

test(
  "R3: uppercase IPv6 from the proxy matches",
  withApp(
    { ADMIN_ALLOWED_IPS: "2001:db8::1", TRUST_PROXY: "1" },
    async ({ send }) => {
      assert.strictEqual(
        (await send("GET", LOGIN, { xff: "2001:DB8::1" })).status,
        200,
      );
    },
  ),
);

test(
  "D1 D2 D3 D6 R1 R2 R4: refusal for an address not on the list",
  withApp(
    { ADMIN_ALLOWED_IPS: "203.0.113.4", TRUST_PROXY: "1" },
    async ({ send }) => {
      const res = await send("GET", LOGIN);
      assert.strictEqual(res.status, 403);
      const body = await res.text();
      assert.ok(!hasLoginForm(body));
      assert.match(body, /<h1[^>]*>\s*Access denied\s*<\/h1>/);
      assert.ok(
        body.includes(
          "This address is not on the allow list for this install.",
        ),
      );
      assert.ok(!body.includes("127.0.0.1"));
      assert.ok(!body.includes("ADMIN_ALLOWED_IPS"));
      assert.ok(!body.includes("/css/admin.css"));
      assert.ok(body.includes('<meta name="robots" content="noindex">'));
      assert.strictEqual(res.headers.get("cache-control"), "no-store");
      assert.strictEqual(res.headers.get("x-robots-tag"), "noindex");

      const upper = await send("GET", "/ADMIN/login");
      assert.strictEqual(upper.status, 403);
      assert.ok(!hasLoginForm(await upper.text()));

      const spoofed = await send("GET", LOGIN, {
        xff: "203.0.113.4, 10.0.0.9",
      });
      assert.strictEqual(spoofed.status, 403);

      assert.strictEqual((await send("HEAD", LOGIN)).status, 403);

      const owner = await send("GET", LOGIN, { xff: "203.0.113.4" });
      assert.strictEqual(owner.status, 200);
      assert.match(await owner.text(), /name="password"/);
    },
  ),
);

test(
  "D4: every admin path is refused, admin APIs with JSON",
  withApp(
    { ADMIN_ALLOWED_IPS: "203.0.113.4", TRUST_PROXY: "1" },
    async ({ send }) => {
      for (const [method, url, wantsJson] of ADMIN_PATHS) {
        const res = await send(method, url, { json: wantsJson });
        assert.strictEqual(res.status, 403, `${method} ${url}`);
        assert.strictEqual(
          res.headers.get("cache-control"),
          "no-store",
          `${method} ${url}`,
        );
        assert.strictEqual(
          res.headers.get("x-robots-tag"),
          "noindex",
          `${method} ${url}`,
        );
        if (wantsJson) {
          assert.deepStrictEqual(
            await res.json(),
            { error: "Forbidden" },
            `${method} ${url}`,
          );
        } else {
          const body = await res.text();
          assert.ok(!hasLoginForm(body), `${method} ${url}`);
          assert.doesNotMatch(body, ADMIN_JS_MARKER, `${method} ${url}`);
          assert.doesNotMatch(body, ADMIN_CSS_MARKER, `${method} ${url}`);
        }
      }
    },
  ),
);

const variantRows = (dir, file, ext) => [
  `/${dir}//${file}.${ext}`,
  `/${dir}/%61${file.slice(1)}.${ext}`,
  `/${dir}/${file}%2e${ext}`,
  `/${dir}/./${file}.${ext}`,
  `/${dir}/x/../${file}.${ext}`,
  `/${dir.toUpperCase()}/${file.toUpperCase()}.${ext.toUpperCase()}`,
  `/${dir}/${file}.${ext}/`,
  `/${dir}/${file}.${ext}//`,
];

test(
  "D4: admin.js path variants never serve the script to a refused address",
  withApp(
    { ADMIN_ALLOWED_IPS: "203.0.113.4", TRUST_PROXY: "1" },
    async ({ raw }) => {
      for (const url of variantRows("js", "admin", "js")) {
        const res = await raw(url);
        assert.strictEqual(res.status, 403, url);
        assert.doesNotMatch(res.body, ADMIN_JS_MARKER, url);
      }
      const double = await raw("/js/%2561dmin.js");
      assert.notStrictEqual(double.status, 200);
      assert.doesNotMatch(double.body, ADMIN_JS_MARKER);
    },
  ),
);

test(
  "D4: admin.css path variants never serve the stylesheet to a refused address",
  withApp(
    { ADMIN_ALLOWED_IPS: "203.0.113.4", TRUST_PROXY: "1" },
    async ({ raw }) => {
      for (const url of variantRows("css", "admin", "css")) {
        const res = await raw(url);
        assert.strictEqual(res.status, 403, url);
        assert.doesNotMatch(res.body, ADMIN_CSS_MARKER, url);
      }
      const double = await raw("/css/%2561dmin.css");
      assert.notStrictEqual(double.status, 200);
      assert.doesNotMatch(double.body, ADMIN_CSS_MARKER);
    },
  ),
);

test("D4: a refused address still gets public static files", async () => {
  const publicDir = path.join(ROOT, "public", "css");
  const probe = path.join(publicDir, "zz-probe.css");
  fs.writeFileSync(probe, "body{color:red}");
  try {
    await runWithApp(
      { ADMIN_ALLOWED_IPS: "203.0.113.4", TRUST_PROXY: "1" },
      async ({ raw }) => {
        const res = await raw("/css/zz-probe.css");
        assert.strictEqual(res.status, 200);
        assert.match(res.body, /color:red/);
      },
    );
  } finally {
    fs.unlinkSync(probe);
  }
});

test(
  "D6: an allowed address still gets the admin script and stylesheet",
  withApp(
    { ADMIN_ALLOWED_IPS: "203.0.113.4", TRUST_PROXY: "1" },
    async ({ send }) => {
      const js = await send("GET", "/js/admin.js", { xff: "203.0.113.4" });
      assert.strictEqual(js.status, 200);
      assert.match(js.headers.get("content-type"), /javascript/);
      assert.match(await js.text(), ADMIN_JS_MARKER);
      const css = await send("GET", "/css/admin.css", { xff: "203.0.113.4" });
      assert.strictEqual(css.status, 200);
      assert.match(css.headers.get("content-type"), /css/);
      assert.match(await css.text(), ADMIN_CSS_MARKER);
    },
  ),
);

test("D5: reading pastes stays public with or without a list", async () => {
  const md = createMarkdown({ content: "# hi" });
  await md.save();
  for (const env of [
    { ADMIN_ALLOWED_IPS: "203.0.113.4", TRUST_PROXY: "1" },
    {},
  ]) {
    await runWithApp(env, async ({ send }) => {
      assert.strictEqual((await send("GET", `/md/${md.key}.md`)).status, 200);
      assert.strictEqual(
        (await send("GET", `/md/raw/${md.key}.md`)).status,
        200,
      );
      assert.strictEqual((await send("GET", `/md/${md.key}`)).status, 301);
      assert.strictEqual((await send("GET", `/md/${md.key}/raw`)).status, 301);
    });
  }
});

const EMPTY_WARNING = /ADMIN_ALLOWED_IPS is empty/;

test("W1: an empty list warns at startup that paste creation is disabled", async () => {
  await runWithApp({}, async ({ stderr }) => {
    const deadline = Date.now() + 3000;
    while (!EMPTY_WARNING.test(stderr()) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.match(stderr(), EMPTY_WARNING);
  });
});

test("W2: a set list does not warn", async () => {
  await runWithApp(
    { ADMIN_ALLOWED_IPS: "127.0.0.1", TRUST_PROXY: "1" },
    async ({ stderr }) => {
      await new Promise((r) => setTimeout(r, 300));
      assert.doesNotMatch(stderr(), EMPTY_WARNING);
    },
  );
});

test(
  "P1: empty list refuses the paste form and create, admin stays open",
  withApp({}, async ({ send }) => {
    const form = await send("GET", "/");
    assert.strictEqual(form.status, 403);
    assert.match(await form.text(), /<h1[^>]*>\s*Access denied\s*<\/h1>/);
    assert.strictEqual(form.headers.get("cache-control"), "no-store");
    assert.strictEqual((await send("POST", "/md/create")).status, 403);
    assert.strictEqual((await send("GET", LOGIN)).status, 200);
  }),
);

test(
  "P2: a refused address gets Access denied on every paste path",
  withApp(
    { ADMIN_ALLOWED_IPS: "203.0.113.4", TRUST_PROXY: "1" },
    async ({ send, post }) => {
      const before = (await createMarkdown.list(1, 1)).total;
      for (const [method, url] of [
        ["GET", "/"],
        ["HEAD", "/"],
        ["POST", "/md/create"],
        ["POST", "/MD/CREATE"],
        ["POST", "/md/create/"],
      ]) {
        assert.strictEqual(
          (await send(method, url)).status,
          403,
          `${method} ${url}`,
        );
      }
      const big = await post("/md/create", "content=" + "a".repeat(700_000));
      assert.strictEqual(big, 403);
      const refused = await send("POST", "/md/create");
      assert.strictEqual(refused.headers.get("cache-control"), "no-store");
      assert.strictEqual((await createMarkdown.list(1, 1)).total, before);
    },
  ),
);

test(
  "P3: an allowed address gets the form and can create",
  withApp(
    { ADMIN_ALLOWED_IPS: "203.0.113.4", TRUST_PROXY: "1" },
    async ({ send }) => {
      const xff = "203.0.113.4";
      const form = await send("GET", "/", { xff });
      assert.strictEqual(form.status, 200);
      assert.ok((await form.text()).includes('action="/md/create"'));
      const headers = { "Content-Type": "application/x-www-form-urlencoded" };
      const created = await send("POST", "/md/create", {
        xff,
        headers,
        body: "content=%23+hi",
      });
      assert.strictEqual(created.status, 302);
      assert.match(created.headers.get("location"), /^\/md\/[\w-]{12}\.md$/);
      const foreign = await send("POST", "/md/create", {
        xff,
        headers: { ...headers, Origin: "https://evil.example" },
        body: "content=%23+hi",
      });
      assert.strictEqual(foreign.status, 403);
    },
  ),
);

const runGuard = (guardFn, reqPath) => {
  const calls = [];
  const guard = () => {
    calls.push("guard");
  };
  const handler = guardPaths(guardFn, guard);
  handler({ path: reqPath }, {}, () => calls.push("next"));
  return calls;
};

test("guardPaths: normalizes before matching", () => {
  const urls = ["/js/admin.js"];
  const hit = [
    "/js/admin.js",
    "/js//admin.js",
    "/js/%61dmin.js",
    "/js/admin%2ejs",
    "/js/./admin.js",
    "/js/x/../admin.js",
    "/JS/ADMIN.JS",
    "/js/admin.js/",
    "/js/admin.js//",
  ];
  for (const p of hit) assert.deepStrictEqual(runGuard(urls, p), ["guard"], p);
  for (const p of ["/js/other.js", "/", "/js/%2561dmin.js", "/js/admin.json"]) {
    assert.deepStrictEqual(runGuard(urls, p), ["next"], p);
  }
});

test("guardPaths: a decode error calls next", () => {
  assert.deepStrictEqual(runGuard(["/js/admin.js"], "/js/%E0%A4%A"), ["next"]);
});

test("guardPaths: the root path is kept and lowercased entries match", () => {
  assert.deepStrictEqual(runGuard(["/"], "/"), ["guard"]);
  assert.deepStrictEqual(runGuard(["/Js/Admin.JS"], "/js/admin.js"), ["guard"]);
});

const runAllowList = (allowed, options, ip) => {
  const calls = [];
  const res = {
    statusCode: null,
    headers: {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    set(name, value) {
      this.headers[name] = value;
      return this;
    },
  };
  const refuse = () => calls.push("refuse");
  const next = () => calls.push("next");
  adminAllowList(allowed, { refuse, ...options })({ ip }, res, next);
  return { calls, res };
};

test("allowWhenEmpty false refuses everyone when the list is empty", () => {
  const { calls, res } = runAllowList(
    [],
    { allowWhenEmpty: false },
    "127.0.0.1",
  );
  assert.deepStrictEqual(calls, ["refuse"]);
  assert.strictEqual(res.statusCode, 403);
  assert.strictEqual(res.headers["Cache-Control"], "no-store");
});

test("allowWhenEmpty defaults to true: empty list calls next", () => {
  assert.deepStrictEqual(runAllowList([], {}, "127.0.0.1").calls, ["next"]);
});

test("allowWhenEmpty false still allows a listed address", () => {
  const { calls } = runAllowList(
    ["203.0.113.4"],
    { allowWhenEmpty: false },
    "203.0.113.4",
  );
  assert.deepStrictEqual(calls, ["next"]);
});

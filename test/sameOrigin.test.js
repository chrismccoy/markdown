const test = require("node:test");
const assert = require("node:assert/strict");
const sameOrigin = require("../middleware/sameOrigin");
const { AppError } = require("../lib/errors");

const run = (headers) => {
  const lower = Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  );
  const req = { headers: lower, get: (name) => lower[name.toLowerCase()] };
  const calls = [];
  sameOrigin(req, {}, (...args) => calls.push(args));
  assert.equal(calls.length, 1);
  return calls[0];
};

const assertRefused = (args) => {
  assert.equal(args.length, 1);
  assert.ok(args[0] instanceof AppError);
  assert.equal(args[0].statusCode, 403);
  assert.equal(args[0].message, "Forbidden");
};

test("no Origin header passes", () => {
  assert.deepEqual(run({ Host: "paste.example" }), []);
});

test("Origin matching Host passes", () => {
  assert.deepEqual(
    run({ Origin: "https://paste.example", Host: "paste.example" }),
    [],
  );
});

test("Origin matching Host with port passes", () => {
  assert.deepEqual(
    run({ Origin: "http://127.0.0.1:3011", Host: "127.0.0.1:3011" }),
    [],
  );
});

test("foreign Origin is refused", () => {
  assertRefused(run({ Origin: "https://evil.example", Host: "paste.example" }));
});

test("Origin null is refused", () => {
  assertRefused(run({ Origin: "null", Host: "paste.example" }));
});

test("unparsable Origin is refused", () => {
  assertRefused(run({ Origin: "not a url", Host: "paste.example" }));
});

test("Origin present but Host missing is refused", () => {
  assertRefused(run({ Origin: "https://paste.example" }));
});

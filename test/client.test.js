const fs = require("fs");
const path = require("path");
const { ready } = require("./helpers/setup");
const { test, before, after } = require("node:test");
const assert = require("node:assert");
const request = require("supertest");
const { JSDOM, VirtualConsole } = require("jsdom");
const app = require("../server");
const { db } = require("../db");
const createMarkdown = require("../models/markdown");
const { login } = require("./helpers/admin");

const ADMIN_JS = fs.readFileSync(
  path.join(__dirname, "..", "public", "js", "admin.js"),
  "utf8",
);
const ROW_FADE_MS = 200;

const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

let dashboardHtml;
let rowId;

before(async () => {
  await ready;
  const md = createMarkdown({ content: "# Hi\n" });
  await md.save();
  rowId = String(md.id);
  await createMarkdown({ content: "# Two\n" }).save();
  const agent = request.agent(app);
  await login(agent);
  dashboardHtml = (await agent.get("/admin")).text;
});
after(() => db.destroy());

const loadDashboard = (fetchStub) => {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (err) => errors.push(err));
  const dom = new JSDOM(dashboardHtml, {
    runScripts: "outside-only",
    url: "http://localhost/admin",
    virtualConsole,
  });
  const { window } = dom;
  const calls = [];
  window.fetch = async (url, init) => {
    calls.push({ url, init });
    return fetchStub(url, init);
  };
  window.eval(ADMIN_JS);
  const doc = window.document;
  return {
    window,
    doc,
    calls,
    errors,
    btn: doc.querySelector(`.delete-btn[data-id="${rowId}"]`),
    trash: doc.getElementById("trashAllBtn"),
  };
};

test("two-click delete removes the row and decrements the count", async () => {
  const { doc, calls, btn } = loadDashboard(async () => ({
    ok: true,
    status: 204,
  }));
  const csrf = doc.querySelector('meta[name="csrf-token"]').content;

  btn.click();
  assert.strictEqual(btn.textContent, "Confirm?");
  assert.ok(btn.closest("td").querySelector(".cancel-btn"));

  btn.click();
  await wait(ROW_FADE_MS + 50);

  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].url, `/admin/markdowns/${rowId}`);
  assert.strictEqual(calls[0].init.method, "DELETE");
  assert.strictEqual(calls[0].init.headers["x-csrf-token"], csrf);
  assert.strictEqual(calls[0].init.headers.Accept, "application/json");
  assert.strictEqual(doc.querySelector(`tr[data-row-id="${rowId}"]`), null);
  assert.ok(
    doc.getElementById("markdownCount").textContent.includes("1 total"),
  );
});

test("cancel restores Delete", () => {
  const { btn, calls } = loadDashboard(async () => ({ ok: true, status: 204 }));
  btn.click();
  btn.closest("td").querySelector(".cancel-btn").click();
  assert.strictEqual(btn.textContent, "Delete");
  assert.strictEqual(btn.closest("td").querySelector(".cancel-btn"), null);
  assert.strictEqual(calls.length, 0);
});

for (const [status, label] of [
  [401, "Logged out"],
  [403, "Reload page"],
  [500, "Error"],
]) {
  test(`failed delete (${status}) shows "${label}" and keeps the row`, async () => {
    const { doc, btn } = loadDashboard(async () => ({ ok: false, status }));
    btn.click();
    btn.click();
    await wait();
    assert.strictEqual(btn.textContent, label);
    assert.strictEqual(btn.disabled, false);
    assert.ok(doc.querySelector(`tr[data-row-id="${rowId}"]`));
    assert.ok(
      doc.getElementById("markdownCount").textContent.includes("2 total"),
    );
  });
}

test("network failure shows Error", async () => {
  const { btn } = loadDashboard(async () => {
    throw new TypeError("network");
  });
  btn.click();
  btn.click();
  await wait();
  assert.strictEqual(btn.textContent, "Error");
});

test("deleting every row shows the empty state and hides trash all", async () => {
  const { doc } = loadDashboard(async () => ({ ok: true, status: 204 }));
  for (const btn of doc.querySelectorAll(".delete-btn")) {
    btn.click();
    btn.click();
  }
  await wait(ROW_FADE_MS + 50);
  assert.strictEqual(doc.querySelector("[data-markdown-table]"), null);
  assert.ok(doc.body.textContent.includes("No markdown yet."));
  assert.ok(
    doc.getElementById("markdownCount").textContent.includes("0 total"),
  );
  assert.strictEqual(doc.getElementById("trashAllBtn"), null);
});

test("trash all asks 'Delete all N?' using the live count, then cancels", async () => {
  const { doc, trash, calls } = loadDashboard(async () => ({
    ok: true,
    status: 204,
  }));
  trash.click();
  assert.strictEqual(trash.textContent, "Delete all 2?");
  const cancel = doc.getElementById("trashAllCancel");
  assert.ok(cancel);
  cancel.click();
  assert.strictEqual(trash.textContent, "Trash all");
  assert.strictEqual(doc.getElementById("trashAllCancel"), null);
  assert.strictEqual(calls.length, 0);
});

test("trash all label follows single deletes", async () => {
  const { trash, btn } = loadDashboard(async () => ({ ok: true, status: 204 }));
  btn.click();
  btn.click();
  await wait(ROW_FADE_MS + 50);
  trash.click();
  assert.strictEqual(trash.textContent, "Delete all 1?");
});

test("confirmed trash all empties the page and resets the URL", async () => {
  const { window, doc, trash, calls } = loadDashboard(async () => ({
    ok: true,
    status: 204,
  }));
  window.history.pushState(null, "", "/admin/page/3");
  const csrf = doc.querySelector('meta[name="csrf-token"]').content;
  trash.click();
  trash.click();
  await wait();
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].url, "/admin/markdowns");
  assert.strictEqual(calls[0].init.method, "DELETE");
  assert.strictEqual(calls[0].init.headers["x-csrf-token"], csrf);
  assert.strictEqual(calls[0].init.headers.Accept, "application/json");
  assert.strictEqual(doc.querySelector("[data-markdown-table]"), null);
  assert.strictEqual(doc.querySelector("[data-pagination]"), null);
  assert.ok(doc.body.textContent.includes("No markdown yet."));
  assert.ok(
    doc.getElementById("markdownCount").textContent.includes("0 total"),
  );
  assert.strictEqual(doc.getElementById("trashAllBtn"), null);
  assert.strictEqual(window.location.pathname, "/admin");
});

for (const [status, label] of [
  [401, "Logged out"],
  [403, "Reload page"],
  [500, "Error"],
]) {
  test(`failed trash all (${status}) shows "${label}" and keeps the rows`, async () => {
    const { doc, trash } = loadDashboard(async () => ({ ok: false, status }));
    trash.click();
    trash.click();
    await wait();
    assert.strictEqual(trash.textContent, label);
    assert.strictEqual(trash.disabled, false);
    assert.strictEqual(doc.querySelectorAll("tr[data-row-id]").length, 2);
    assert.strictEqual(doc.getElementById("trashAllCancel"), null);
  });
}

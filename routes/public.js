const express = require("express");
const createMarkdown = require("../models/markdown");
const { MAX_CONTENT_BYTES } = require("../config");
const { AppError, ContentTooLargeError } = require("../lib/errors");

const contentBytes = (content) =>
  Buffer.byteLength(content.replace(/\r\n/g, "\n"));

let ticks = 0;

const periodically = async (fn, { every }) => {
  if (ticks % every === 0) await fn();
  ticks++;
};

const markdownControllerBefore = {};

const createMarkdownController = (req, resp, next) => ({
  request: req,
  response: resp,
  _next: next,
  data: {},
  _nextCalled: false,

  get params() {
    return { ...this.request.params, ...this.request.body };
  },

  render(...args) {
    if (this._nextCalled) return;
    this.response.render(...args);
  },

  text(content, { contentType = "text" } = {}) {
    if (this._nextCalled) return;
    this.response.contentType(contentType);
    this.response.send(content);
  },

  redirect(url, { status = 302 } = {}) {
    if (this._nextCalled) return;
    this.response.redirect(status, url);
  },

  next() {
    this._nextCalled = true;
    this._next();
  },

  async handle(action) {
    const beforeAction = markdownControllerBefore[action];
    if (beforeAction) await beforeAction.apply(this);
    await this[action]();
  },

  new() {
    this.render("new", {});
  },

  async loadMarkdown() {
    const markdown = await createMarkdown.findByKey(this.params.key);
    if (!markdown || markdown.isExpired) {
      if (markdown) markdown.destroy().catch((err) => console.error(err));
      return this.next();
    }
    this.data.markdown = markdown;
  },

  async show() {
    await this.loadMarkdown();
    if (this._nextCalled) return;
    this.render("show", { markdown: this.data.markdown });
  },

  async raw() {
    await this.loadMarkdown();
    if (this._nextCalled) return;
    this.text(this.data.markdown.content);
  },

  async redirectToShow() {
    await this.loadMarkdown();
    if (this._nextCalled) return;
    this.redirect(this.data.markdown.url, { status: 301 });
  },

  async redirectToRaw() {
    await this.loadMarkdown();
    if (this._nextCalled) return;
    this.redirect(this.data.markdown.rawUrl, { status: 301 });
  },

  async create() {
    const { content } = this.params;
    if (typeof content !== "string") {
      throw new AppError("Content must be a single text field.", 400);
    }
    if (!content.trim()) return this.redirect("/");
    if (contentBytes(content) > MAX_CONTENT_BYTES)
      throw new ContentTooLargeError(MAX_CONTENT_BYTES);

    const markdown = createMarkdown({ content });
    await markdown.save();
    this.redirect(markdown.url);

    periodically(
      async () => {
        const count = await createMarkdown.deleteExpired();
        console.log(`Deleting old markdown: ${count}`);
      },
      { every: 100 },
    ).catch((err) => console.error(err));
  },
});

const router = express.Router();

router.use("/md", (_req, res, next) => {
  res.set("X-Robots-Tag", "noindex, nofollow");
  next();
});

const handle = (action) => (req, res, next) =>
  createMarkdownController(req, res, next).handle(action);

router.get("/", handle("new"));
router.get("/md/raw/:key.md", handle("raw"));
router.get("/md/:key.md", handle("show"));
router.get("/md/:key/raw", handle("redirectToRaw"));
router.get("/md/:key", handle("redirectToShow"));
router.post("/md/create", handle("create"));

module.exports = router;

const path = require("path");
const crypto = require("crypto");
const express = require("express");
const { STATUS_CODES } = require("http");
const bodyParser = require("body-parser").urlencoded;
const helmet = require("helmet");
const cookieParser = require("cookie-parser");
const session = require("express-session");
const publicRoutes = require("./routes/public");
const adminRoutes = require("./routes/admin");
const { createCsrf } = require("./middleware/csrf");
const {
  createErrorHandler,
  notFoundHandler,
  wantsJson,
} = require("./middleware/errors");
const { adminAllowList, guardPaths } = require("./middleware/adminAllowList");
const sameOrigin = require("./middleware/sameOrigin");
const noStore = require("./middleware/noStore");
const format = require("./lib/format");
const { KnexSessionStore } = require("./lib/sessionStore");
const { db } = require("./db");
const {
  PORT,
  BIND_IP,
  TRUST_PROXY,
  ADMIN_ALLOWED_IPS,
  IS_PRODUCTION,
  SESSION_SECRET,
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_MS,
  CSRF_SECRET,
  CSRF_COOKIE_NAME,
  SITE,
  MAX_CONTENT_BYTES,
} = require("./config");

const { csrfMiddleware, csrfErrorHandler } = createCsrf({
  secret: CSRF_SECRET,
  cookieName: CSRF_COOKIE_NAME,
  secure: IS_PRODUCTION,
});

const refuseAdmin = (req, res) => {
  if (wantsJson(req)) return res.json({ error: "Forbidden" });
  return res.render("admin/forbidden");
};

const app = express();

app.set("view engine", "pug");
app.set("views", path.join(__dirname, "views"));
app.set("trust proxy", TRUST_PROXY);
app.locals.site = SITE;
app.locals.format = format;
app.locals.maxContentBytes = MAX_CONTENT_BYTES;

app.use((_req, res, next) => {
  res.locals.cspNonce = crypto.randomBytes(16).toString("base64");
  next();
});

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", (_req, res) => `'nonce-${res.locals.cspNonce}'`],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:", "https:"],
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'self'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        upgradeInsecureRequests: IS_PRODUCTION ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    // helmet's default no-referrer makes browsers send Origin: null on the
    // paste form POST, which sameOrigin refuses. same-origin keeps the real Origin.
    referrerPolicy: { policy: "same-origin" },
  }),
);

const adminGuard = adminAllowList(ADMIN_ALLOWED_IPS, { refuse: refuseAdmin });

app.use("/admin", adminGuard);

app.use(guardPaths(["/css/admin.css", "/js/admin.js"], adminGuard));

const pasteGuard = adminAllowList(ADMIN_ALLOWED_IPS, {
  refuse: refuseAdmin,
  allowWhenEmpty: false,
});
app.get("/", pasteGuard);
app.post("/md/create", pasteGuard, sameOrigin);

app.use(express.static(path.join(__dirname, "public")));

const VENDOR_FILES = {
  "marked.umd.js": path.join(
    __dirname,
    "node_modules",
    "marked",
    "lib",
    "marked.umd.js",
  ),
  "purify.min.js": path.join(
    __dirname,
    "node_modules",
    "dompurify",
    "dist",
    "purify.min.js",
  ),
};

app.get("/vendor/:file", (req, res, next) => {
  const file =
    Object.hasOwn(VENDOR_FILES, req.params.file) &&
    VENDOR_FILES[req.params.file];
  if (!file) return next();
  res.sendFile(file);
});
app.use(bodyParser({ extended: false, limit: MAX_CONTENT_BYTES * 6 + 1024 }));

app.use(publicRoutes);

app.use(
  "/admin",
  noStore,
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:"],
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'self'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  }),
  cookieParser(),
  session({
    name: SESSION_COOKIE_NAME,
    secret: SESSION_SECRET,
    store: new KnexSessionStore({ db }),
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "strict",
      secure: IS_PRODUCTION,
      maxAge: SESSION_MAX_AGE_MS,
    },
  }),
  csrfMiddleware,
);

app.use(adminRoutes);
app.use("/admin", notFoundHandler, csrfErrorHandler, createErrorHandler());

app.use((err, _req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status ?? err.statusCode ?? 500;
  if (status >= 400 && status < 500) {
    const message =
      status === 413
        ? `Markdown is too large. Max is ${MAX_CONTENT_BYTES / 1000} KB.`
        : "The request could not be completed.";
    return res
      .status(status)
      .render("error", {
        code: status,
        heading: STATUS_CODES[status],
        message,
      });
  }
  console.error(err.stack);
  res.status(500).render("500");
});

app.use((_req, res) => {
  res.status(404).render("404");
});

module.exports = app;

if (require.main === module) {
  if (ADMIN_ALLOWED_IPS.length === 0) {
    console.warn(
      "ADMIN_ALLOWED_IPS is empty, so paste creation is disabled for everyone. Set it to the addresses allowed to create pastes.",
    );
  }
  app.listen(PORT, BIND_IP, () => {
    console.log(`The app is running at http://${BIND_IP}:${PORT}`);
  });
}

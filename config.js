const path = require("path");
const { parseAllowedIps } = require("./lib/ipRange");

require("dotenv").config({ path: path.join(__dirname, ".env"), quiet: true });

const SERVER_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

const SECRET_HINT = `Generate one with: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`;

const env = process.env;

const isSet = (name) => env[name] !== undefined && env[name] !== "";

const requiredString = (name, hint) => {
  if (!isSet(name))
    throw new Error(
      `Missing required env var ${name}${hint ? `. ${hint}` : ""}`,
    );
  return env[name];
};

const MIN_SECRET_LENGTH = 32;

const requiredSecret = (name) => {
  const value = requiredString(name, SECRET_HINT);
  if (value.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `${name} must be at least ${MIN_SECRET_LENGTH} characters. ${SECRET_HINT}`,
    );
  }
  return value;
};

const optionalString = (name, fallback) => (isSet(name) ? env[name] : fallback);

const requireNonNegativeInt = (name, fallback) => {
  if (!isSet(name)) return fallback;
  if (!/^\d+$/.test(env[name]))
    throw new Error(`${name} must be a non-negative integer`);
  return Number(env[name]);
};

const requireTimeZone = (name, fallback) => {
  if (!isSet(name)) return fallback;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: env[name] });
  } catch {
    throw new Error(`${name} must be an IANA time zone, e.g. America/Toronto`);
  }
  return env[name];
};

const requireAdminAllowedIps = (name, trustProxy) => {
  const list = parseAllowedIps(optionalString(name, ""));
  if (list.length && trustProxy === 0) {
    throw new Error(
      `${name} needs TRUST_PROXY set as well, or every request looks like it came from the proxy.` +
        " Use TRUST_PROXY=1 behind one reverse proxy, and make sure that proxy overwrites" +
        " X-Forwarded-For rather than passing the client's own value through.",
    );
  }
  return list;
};

const TRUST_PROXY = requireNonNegativeInt("TRUST_PROXY", 0);

const IS_PRODUCTION = env.NODE_ENV === "production";

if (IS_PRODUCTION && !isSet("TRUST_PROXY")) {
  console.warn(
    "TRUST_PROXY is not set; assuming no reverse proxy. Set it to the number of proxies in front" +
      " of the app (0 for none), or the login rate limit counts every client as one address.",
  );
}

module.exports = {
  IS_PRODUCTION,
  ADMIN_USERNAME: requiredString("ADMIN_USERNAME"),
  ADMIN_PASSWORD: requiredString("ADMIN_PASSWORD"),
  SESSION_SECRET: requiredSecret("SESSION_SECRET"),
  CSRF_SECRET: requiredSecret("CSRF_SECRET"),
  DISPLAY_TIME_ZONE: requireTimeZone("DISPLAY_TIME_ZONE", SERVER_TIME_ZONE),
  TRUST_PROXY,
  ADMIN_ALLOWED_IPS: requireAdminAllowedIps("ADMIN_ALLOWED_IPS", TRUST_PROXY),
  DB_PATH: path.resolve(
    __dirname,
    optionalString("DB_PATH", path.join("db", "db.sqlite")),
  ),
  PORT: optionalString("PORT", 3011),
  BIND_IP: optionalString("IP_ADDRESS", "127.0.0.1"),
  PER_PAGE: 20,
  MAX_CONTENT_BYTES: 100_000,
  RATE_LIMIT_WINDOW_MS: 15 * 60 * 1000,
  LOGIN_RATE_LIMIT_MAX: 10,
  SESSION_COOKIE_NAME: "markdown.sid",
  SESSION_MAX_AGE_MS: 24 * 60 * 60 * 1000,
  CSRF_COOKIE_NAME: IS_PRODUCTION ? "__Host-markdown-csrf" : "__markdown-csrf",
  SITE: { name: "Markdown", tagline: "Admin" },
};

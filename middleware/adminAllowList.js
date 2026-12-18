const path = require("path");
const { normalizeIp, parseEntry, matchesAny } = require("../lib/ipRange");
const noStore = require("./noStore");

const refuseWithText = (req, res) => {
  res.type("text/plain").send("Forbidden");
};

const adminAllowList = (
  allowed,
  { refuse = refuseWithText, allowWhenEmpty = true } = {},
) => {
  const entries = allowed.map(parseEntry);

  return (req, res, next) => {
    if (!entries.length && allowWhenEmpty) return next();

    const address = normalizeIp(req.ip);
    if (matchesAny(entries, address)) return next();

    res.status(403);
    return noStore(req, res, () => refuse(req, res, address));
  };
};

const guardPaths = (urls, guard) => {
  const guarded = new Set(urls.map((url) => url.toLowerCase()));

  return (req, res, next) => {
    let decoded;
    try {
      decoded = decodeURIComponent(req.path);
    } catch {
      return next();
    }
    let normalized = path.posix.normalize(decoded);
    if (normalized.length > 1)
      normalized = normalized.replace(/\/+$/, "") || "/";
    if (guarded.has(normalized.toLowerCase())) return guard(req, res, next);
    return next();
  };
};

module.exports = { adminAllowList, guardPaths };

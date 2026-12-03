const { AppError } = require("../lib/errors");

const sameOrigin = (req, res, next) => {
  const origin = req.get("origin");
  if (origin === undefined) return next();

  try {
    if (new URL(origin).host === req.get("host")) return next();
  } catch {
    // unparsable Origin (including "null") falls through to refusal
  }
  return next(new AppError("Forbidden", 403));
};

module.exports = sameOrigin;

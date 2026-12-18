const { STATUS_CODES } = require("http");
const { AppError } = require("../lib/errors");

const ERROR_MAP = {
  401: {
    heading: "Unauthorized",
    message: "Log in to continue.",
  },
  403: {
    heading: "Forbidden",
    message: "You do not have permission to perform this action.",
  },
  404: {
    heading: "Not Found",
    message: "The markdown you're looking for doesn't exist or has expired.",
  },
  429: { heading: "Too Many Requests" },
  500: {
    heading: "Internal Server Error",
    message: "Something unexpected went wrong. We're working on it.",
  },
};

const wantsJson = (req) => req.accepts(["html", "json"]) === "json";

const CLIENT_ERROR_MESSAGE = "The request could not be completed.";

const defaultsFor = (statusCode) => {
  if (ERROR_MAP[statusCode]) return ERROR_MAP[statusCode];
  const isClientError = statusCode >= 400 && statusCode < 500;
  return {
    heading: STATUS_CODES[statusCode] || ERROR_MAP[500].heading,
    message: isClientError ? CLIENT_ERROR_MESSAGE : ERROR_MAP[500].message,
  };
};

const respond = (req, res, statusCode, message) => {
  const defaults = defaultsFor(statusCode);
  const body =
    statusCode === 404 ? defaults.message : message || defaults.message;

  if (wantsJson(req)) {
    return res.status(statusCode).json({ error: body });
  }

  res.status(statusCode).render("admin/error", {
    code: statusCode,
    heading: defaults.heading,
    message: body,
  });
};

const createErrorHandler =
  ({ logger = console } = {}) =>
  (err, req, res, next) => {
    if (res.headersSent) return next(err);

    if (err instanceof AppError) {
      return respond(req, res, err.statusCode, err.message);
    }

    logger.error(err.stack);
    respond(req, res, 500);
  };

const notFoundHandler = (req, res) => respond(req, res, 404);

module.exports = { createErrorHandler, notFoundHandler, respond, wantsJson };

const { DISPLAY_TIME_ZONE } = require("../config");

const BYTES_PER_KB = 1_000;
const BYTES_PER_MB = 1_000_000;

const MINUTE_IN_SECONDS = 60;
const HOUR_IN_SECONDS = 3600;
const DAY_IN_SECONDS = 86_400;
const YEAR_IN_SECONDS = 365 * DAY_IN_SECONDS;

const UNITS = [
  [DAY_IN_SECONDS, "day"],
  [HOUR_IN_SECONDS, "hour"],
  [MINUTE_IN_SECONDS, "minute"],
];

const largestUnit = (seconds) => UNITS.find(([size]) => seconds >= size);

const pluralize = (count, unit) => `${count} ${unit}${count === 1 ? "" : "s"}`;

const formatSize = (bytes) => {
  if (bytes >= BYTES_PER_MB) return `${(bytes / BYTES_PER_MB).toFixed(2)} MB`;
  if (bytes >= BYTES_PER_KB) return `${(bytes / BYTES_PER_KB).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
};

const timeLeft = (expiresAt) => {
  if (expiresAt === null) return "never";
  const seconds = (expiresAt - Date.now()) / 1000;
  if (seconds < 0) return "expired";
  if (seconds < MINUTE_IN_SECONDS)
    return pluralize(Math.round(seconds), "second");
  if (seconds >= YEAR_IN_SECONDS)
    return `${(seconds / YEAR_IN_SECONDS).toFixed(1)} years`;
  const [size, unit] = largestUnit(seconds);
  return pluralize(Math.round(seconds / size), unit);
};

const dateTime = (date) =>
  date ? date.toLocaleString("en-US", { timeZone: DISPLAY_TIME_ZONE }) : "—";

module.exports = { formatSize, timeLeft, dateTime };

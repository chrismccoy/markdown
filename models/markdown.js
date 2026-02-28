const { nanoid } = require('nanoid');
const { db } = require('../db');




const round = (number, precision) => Number(number.toFixed(precision));

const DAY_IN_MILLIS = 24 * 60 * 60 * 1000;
const YEAR_IN_MILLIS = DAY_IN_MILLIS * 365;

const MAX_KEY_ATTEMPTS = 3;

const isKeyCollision = (err) =>
  err.code === "SQLITE_CONSTRAINT" && /UNIQUE constraint failed: markdowns\.key/.test(err.message);

const createMarkdown = (data) => ({
  ...data,

  get ttl() {
    return (new Date(this.expires_at) - new Date()) / 1000;
  },

  get ttlText() {
    const ttlInSeconds = this.ttl;
    const ttlInHours = ttlInSeconds / 3600;
    const ttlInDays = ttlInSeconds / (DAY_IN_MILLIS / 1000);
    const ttlInYears = ttlInSeconds / (YEAR_IN_MILLIS / 1000);

    if (ttlInSeconds < 60)        return `${round(ttlInSeconds, 0)} seconds`;
    else if (ttlInSeconds < 3600) return `${round(ttlInSeconds / 60, 0)} minutes`;
    else if (ttlInHours < 24)     return `${round(ttlInHours, 0)} hours`;
    else if (ttlInDays < 365)     return `${round(ttlInDays, 0)} days`;
    else                          return `${round(ttlInYears, 0)} years`;
  },

  get kbSize() {
    return Buffer.byteLength(this.content) / 1000;
  },

  get kbSizeText() {
    return this.kbSize > 1 ? `${round(this.kbSize, 1)}<sup>KB</sup>` : "";
  },

  get isExpired() {
    return this.ttl < 0;
  },

  get lineCount() {
    return this.content.split("\n").length;
  },

  get url() {
    return `/md/${this.key}.md`;
  },

  get rawUrl() {
    return `/md/raw/${this.key}.md`;
  },

  async destroy() {
    await db("markdowns").where("id", this.id).delete();
  },

  async save() {
    this.expires_at = new Date(Date.now() + YEAR_IN_MILLIS).toISOString();

    let id;
    for (let attempt = 1; ; attempt++) {
      this.uuid = createMarkdown.generateKey();
      this.key = this.uuid;
      try {
        [id] = await db("markdowns").insert({
          content: this.content,
          uuid: this.uuid,
          key: this.key,
          expires_at: this.expires_at,
        });
        break;
      } catch (err) {
        if (!isKeyCollision(err) || attempt >= MAX_KEY_ATTEMPTS) throw err;
      }
    }

    const row = await db("markdowns").where("id", id).first();
    Object.assign(this, { ...row, expires_at: new Date(row.expires_at) });
  },
});

const rowToMarkdown = (row) => createMarkdown({ ...row, expires_at: new Date(row.expires_at) });

createMarkdown.generateKey = () => nanoid(12);

createMarkdown.findByKey = async (key) => {
  const row = await db("markdowns").where("key", key).first();
  return row ? rowToMarkdown(row) : null;
};

createMarkdown.deleteExpired = async () =>
  db("markdowns").where("expires_at", "<", new Date().toISOString()).delete();

const isPositiveInt = (n) => Number.isSafeInteger(n) && n > 0;

const parseUtc = (value) => new Date(`${String(value).replace(" ", "T")}Z`);

const rowToListItem = (row) =>
  Object.assign(rowToMarkdown(row), {
    createdAt: row.created_at ? parseUtc(row.created_at) : null,
    sizeBytes: Buffer.byteLength(row.content),
  });

createMarkdown.countAll = async () => {
  const [{ count }] = await db("markdowns").count("id as count");
  return Number(count);
};

createMarkdown.list = async (page, perPage) => {
  if (!isPositiveInt(page) || !isPositiveInt(perPage)) {
    throw new RangeError(`list needs positive integers, got page=${page} perPage=${perPage}`);
  }

  const [rows, total] = await Promise.all([
    db("markdowns")
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .limit(perPage)
      .offset((page - 1) * perPage),
    createMarkdown.countAll(),
  ]);

  return { markdowns: rows.map(rowToListItem), total, totalPages: Math.ceil(total / perPage) };
};

createMarkdown.deleteAll = async () => db("markdowns").delete();

createMarkdown.deleteById = async (id) => {
  await db("markdowns").where("id", id).delete();
};

module.exports = createMarkdown;

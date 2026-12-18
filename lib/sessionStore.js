const session = require("express-session");

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

const noop = () => {};

const settle = (promise, callback) => {
  promise.then(
    (value) => process.nextTick(callback, null, value),
    (err) => process.nextTick(callback, err),
  );
};

class KnexSessionStore extends session.Store {
  constructor({ db, table = "sessions", pruneIntervalMs = 15 * 60 * 1000 }) {
    super();
    this.db = db;
    this.table = table;
    if (pruneIntervalMs > 0) {
      this.pruneTimer = setInterval(() => {
        this.prune().catch((err) => console.error(err));
      }, pruneIntervalMs);
      this.pruneTimer.unref();
    }
  }

  expiryOf(sess) {
    const expires = sess.cookie?.expires;
    return expires ? new Date(expires).getTime() : Date.now() + DEFAULT_TTL_MS;
  }

  get(sid, callback) {
    settle(
      this.db(this.table)
        .where("sid", sid)
        .first()
        .then((row) =>
          row && row.expires_at > Date.now() ? JSON.parse(row.sess) : null,
        ),
      callback,
    );
  }

  set(sid, sess, callback = noop) {
    const row = {
      sid,
      sess: JSON.stringify(sess),
      expires_at: this.expiryOf(sess),
    };
    settle(this.db(this.table).insert(row).onConflict("sid").merge(), callback);
  }

  destroy(sid, callback = noop) {
    settle(this.db(this.table).where("sid", sid).delete(), callback);
  }

  touch(sid, sess, callback = noop) {
    settle(
      this.db(this.table)
        .where("sid", sid)
        .update({ expires_at: this.expiryOf(sess) }),
      callback,
    );
  }

  prune() {
    return this.db(this.table).where("expires_at", "<=", Date.now()).delete();
  }
}

module.exports = { KnexSessionStore };

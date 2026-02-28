const knex = require("knex");
const { DB_PATH } = require("./config");

const db = knex({
  client: "sqlite3",
  connection: { filename: DB_PATH },
  useNullAsDefault: true,
});

module.exports = { db };

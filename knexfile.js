const path = require("path");

require("dotenv").config({ path: path.join(__dirname, ".env"), quiet: true });

module.exports = {
  client: "sqlite3",
  connection: {
    filename: path.resolve(
      __dirname,
      process.env.DB_PATH || path.join("db", "db.sqlite"),
    ),
  },
  useNullAsDefault: true,
  migrations: {
    directory: path.join(__dirname, "db", "migrations"),
  },
};

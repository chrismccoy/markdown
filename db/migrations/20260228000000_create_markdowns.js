exports.up = (knex) =>
  knex.schema.createTable("markdowns", (table) => {
    table.increments("id");
    table.string("uuid", 100);
    table.string("key", 100).unique();
    table.string("content", 100000).notNullable();
    table.datetime("expires_at").notNullable();
    table.timestamps(false, true);
  });

exports.down = (knex) => knex.schema.dropTable("markdowns");

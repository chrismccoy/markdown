exports.up = (knex) =>
  knex.schema.createTable("sessions", (table) => {
    table.string("sid", 255).primary();
    table.text("sess").notNullable();
    table.bigInteger("expires_at").notNullable().index();
  });

exports.down = (knex) => knex.schema.dropTable("sessions");

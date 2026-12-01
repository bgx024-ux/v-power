require("dotenv").config();

const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");

if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL must be set before running database migrations.");
}

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === "disable"
        ? false
        : process.env.DATABASE_SSL === "require" || process.env.NODE_ENV === "production"
            ? { rejectUnauthorized: true }
            : false
});

async function migrate() {
    const schema = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
    await pool.query(schema);
    console.log("Database schema is up to date.");
}

migrate()
    .catch(error => {
        console.error("Database migration failed:", error.message);
        process.exitCode = 1;
    })
    .finally(() => pool.end());

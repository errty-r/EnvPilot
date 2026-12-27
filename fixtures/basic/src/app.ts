const port = Number(process.env.PORT);
const api = process.env.API_URL;
const db = process.env.DB_PASSWORD;
const mode = process.env.NODE_ENV;
const missing = process.env.MISSING_VAR;
console.log(port, api, db, mode, missing);

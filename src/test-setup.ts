// Runs before every test file. Modules read the environment once, on first import, so
// these have to be set before any of them load, whatever order the files run in.
const port = 18_000 + Math.floor(Math.random() * 1000);
process.env.PORT = String(port);
process.env.DATABASE_PATH = `./data/test-${port}.sqlite`;
process.env.SENTRY_SEED_DSN = '';

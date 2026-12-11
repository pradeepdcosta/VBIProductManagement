// The portal reads its database from DATABASE_URL. Some platforms (e.g. DaVinci) pass the
// connection as separate variables instead: DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD.
// When DATABASE_URL is missing, build it from those.

export function ensureDatabaseUrl() {
  if (process.env.DATABASE_URL) return 'DATABASE_URL';
  const { DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD } = process.env;
  if (!DB_HOST || !DB_NAME || !DB_USER) return null;
  const auth = `${encodeURIComponent(DB_USER)}${DB_PASSWORD ? `:${encodeURIComponent(DB_PASSWORD)}` : ''}`;
  process.env.DATABASE_URL = `postgresql://${auth}@${DB_HOST}:${DB_PORT || 5432}/${encodeURIComponent(DB_NAME)}`;
  return 'DB_HOST / DB_PORT / DB_NAME / DB_USER / DB_PASSWORD';
}

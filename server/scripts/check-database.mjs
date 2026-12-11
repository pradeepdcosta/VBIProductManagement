// Runs before anything else on every start (server/scripts/start.mjs).
//
// The portal must always run on its existing database. This check reports which database it
// connected to and what is in it, and — in production — refuses to start on an empty one, so a
// redeploy that points at a new, empty database fails loudly instead of looking like data loss.
// For the very first install only, set ALLOW_EMPTY_DATABASE=true.

import { PrismaClient } from '@prisma/client';
import { ensureDatabaseUrl } from './database-url.mjs';

ensureDatabaseUrl();
const prisma = new PrismaClient();

// "host:port/database" from DATABASE_URL, without the user name or password
function target() {
  try {
    const u = new URL(process.env.DATABASE_URL);
    return `${u.hostname}:${u.port || 5432}${u.pathname}`;
  } catch {
    return '(DATABASE_URL is not set or not valid)';
  }
}

const TABLES = [
  ['products', 'products'],
  ['npd_initiatives', 'NPD actions'],
  ['npd_epics', 'epics'],
  ['feature_requests', 'product requests'],
  ['business_cases', 'business cases'],
  ['users', 'users'],
];

async function main() {
  console.log(`Database: ${target()}`);
  const counts = {};
  for (const [table, label] of TABLES) {
    const [{ exists }] = await prisma.$queryRawUnsafe(`SELECT to_regclass('public.${table}') IS NOT NULL AS exists`);
    counts[label] = exists ? Number((await prisma.$queryRawUnsafe(`SELECT COUNT(*)::int AS n FROM "${table}"`))[0].n) : 0;
  }
  console.log(`Contains: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ')}`);

  const empty = Object.values(counts).every((n) => n === 0);
  if (!empty) return;

  if (process.env.ALLOW_EMPTY_DATABASE === 'true') {
    console.log('The database is empty — starting a NEW install (ALLOW_EMPTY_DATABASE=true).');
    console.log('Remove ALLOW_EMPTY_DATABASE (or set it to false) once the portal is running.');
    return;
  }
  if (process.env.NODE_ENV !== 'production') {
    console.log('The database is empty (development) — starting anyway.');
    return;
  }

  console.error([
    '',
    '================================================================================',
    '  STOPPED: the portal is connected to an EMPTY database.',
    '',
    `  Database: ${target()}`,
    '',
    '  On a redeploy this means the portal is NOT pointing at the database that holds',
    '  your data — e.g. the new version was installed in a different folder (Docker',
    '  creates a new, empty database volume per folder), a new app was created on the',
    '  hosting platform (each app gets its own new database), or DATABASE_URL changed.',
    '  Your data is not deleted: point the portal back at the existing database.',
    '  See README → "Updating to a new version".',
    '',
    '  Only for the very first install: set ALLOW_EMPTY_DATABASE=true for the first',
    '  start, then remove it.',
    '================================================================================',
    '',
  ].join('\n'));
  process.exitCode = 3; // start.mjs shows an explanation page for this
}

main()
  .catch((err) => {
    console.error(`Could not check the database (${target()}): ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

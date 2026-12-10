#!/usr/bin/env node
// Production start: check the database, apply database updates, start the server.
// No data is ever inserted here — everything the portal shows comes from its database
// (loaded through Admin → Product Taxonomy / NPD Import and entered in the portal).
import { execSync, spawn } from 'child_process';
import { fileURLToPath } from 'url';
import path from 'path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..', '..');

function run(cmd) {
  console.log(`▶ ${cmd}`);
  execSync(cmd, { cwd: root, stdio: 'inherit' });
}

try {
  // 1. Make sure this is the portal's existing database (stops on an empty one in production)
  console.log('Checking the database...');
  run('node server/scripts/check-database.mjs');

  // 2. Database updates: add new tables / columns; each runs once per database, existing data is kept
  console.log('\nApplying database updates...');
  run('npx prisma migrate deploy --schema=server/prisma/schema.prisma');
} catch {
  process.exit(1);
}

// 3. Start the server (spawn so it takes over the process)
console.log('\nStarting the portal...');
const server = spawn('node', ['server/index.js'], {
  cwd: root,
  stdio: 'inherit',
  env: process.env,
});

server.on('close', (code) => process.exit(code));

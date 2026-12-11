#!/usr/bin/env node
// Production start: check the database, apply database updates, start the server.
// No data is ever inserted here — everything the portal shows comes from its database
// (loaded through Admin → Product Taxonomy / NPD Import and entered in the portal).
//
// If the portal can't start (empty database, database unreachable, update failed) it does not
// just exit: it serves a page explaining why, so the reason is visible in the browser and not
// only in the log ("bad gateway" / "no available server" otherwise).
import { spawnSync, spawn } from 'child_process';
import http from 'http';
import { fileURLToPath } from 'url';
import path from 'path';
import { ensureDatabaseUrl } from './database-url.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..', '..');
// In production the hosting platform's PORT wins (e.g. DaVinci: 8080) even if API_PORT is left over;
// on a PC API_PORT wins (tools there may set PORT for the web app)
const PORT = process.env.NODE_ENV === 'production'
  ? process.env.PORT || process.env.API_PORT || 3001
  : process.env.API_PORT || process.env.PORT || 3001;

function run(cmd, args) {
  console.log(`▶ ${cmd} ${args.join(' ')}`);
  return spawnSync(cmd, args, { cwd: root, stdio: 'inherit', env: process.env, shell: process.platform === 'win32' }).status;
}

function databaseLabel() {
  try {
    const u = new URL(process.env.DATABASE_URL);
    return `${u.hostname}:${u.port || 5432}${u.pathname}`;
  } catch {
    return '(not set)';
  }
}

// Serve an explanation page instead of the portal, and keep running
function serveStopped(title, lines) {
  console.error(`\nNOT STARTED: ${title}\nServing an explanation page on port ${PORT}.`);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const html = `<!doctype html><meta charset="utf-8"><title>VBI portal not started</title>
<body style="font-family:system-ui,sans-serif;background:#111;color:#eee;display:flex;justify-content:center;padding:60px 20px">
<div style="max-width:720px;background:#1c1c1c;border:1px solid #e60000;border-radius:12px;padding:28px 32px">
<div style="color:#e60000;font-weight:700;letter-spacing:.05em;font-size:12px">VBI PRODUCT INTELLIGENCE PORTAL — NOT STARTED</div>
<h1 style="font-size:22px;margin:10px 0 16px">${esc(title)}</h1>
${lines.map((l) => `<p style="line-height:1.55;color:#ccc;margin:0 0 12px">${esc(l)}</p>`).join('')}
<p style="color:#888;font-size:12px;margin-top:20px">Database: ${esc(databaseLabel())} · Details are in the application log.</p>
</div></body>`;
  http.createServer((req, res) => {
    const health = req.url === '/health';
    res.writeHead(503, { 'Content-Type': health ? 'application/json' : 'text/html; charset=utf-8' });
    res.end(health ? JSON.stringify({ status: 'not started', reason: title }) : html);
  }).listen(PORT, () => console.error(`Explanation page on port ${PORT}`));
}

// 0. Database connection (DATABASE_URL, or DaVinci-style DB_HOST / DB_NAME / … variables)
const source = ensureDatabaseUrl();
if (!source) {
  serveStopped('No database is configured', [
    'Neither DATABASE_URL nor DB_HOST / DB_PORT / DB_NAME / DB_USER / DB_PASSWORD is set.',
    'Add a database to the app (or set DATABASE_URL) and deploy again.',
  ]);
} else {
  console.log(`Database settings from: ${source}`);

  // 1. Make sure this is the portal's existing database (exit 3 = empty database in production)
  console.log('Checking the database...');
  const check = run('node', ['server/scripts/check-database.mjs']);

  if (check === 3) {
    serveStopped('The portal is connected to an EMPTY database', [
      "Its data is not here. On a platform like DaVinci each new app gets its own new, empty database — the team's data is in the database of the app used before. Deploy the new version into that same app (update its code and trigger the deployment) instead of creating a new app.",
      'Only if this is meant to be a brand-new installation: add the environment variable ALLOW_EMPTY_DATABASE = true, deploy again, load the product taxonomy and NPD files in Admin, then set it back to false.',
    ]);
  } else if (check !== 0) {
    serveStopped('The database could not be reached', [
      'The portal could not connect to its database or read it. Check that the database is running and that the connection settings are right, then deploy again.',
    ]);
  } else {
    // 2. Database updates: add new tables / columns; each runs once per database, existing data is kept
    console.log('\nApplying database updates...');
    const migrate = run('npx', ['prisma', 'migrate', 'deploy', '--schema=server/prisma/schema.prisma']);
    if (migrate !== 0) {
      serveStopped('Database updates could not be applied', [
        'Applying the database updates (prisma migrate deploy) failed. Nothing was deleted. The error is in the application log.',
      ]);
    } else {
      // 3. Start the server (spawn so it takes over the process)
      console.log('\nStarting the portal...');
      const server = spawn('node', ['server/index.js'], { cwd: root, stdio: 'inherit', env: process.env });
      server.on('close', (code) => process.exit(code));
    }
  }
}

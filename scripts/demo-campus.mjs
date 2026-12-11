import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import express from 'express';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import app from '../apps/api/src/app.js';
import { createCampusDemo } from '../apps/api/src/seed/campus-demo.js';

// Deliberately ignores MONGODB_URI; only a fresh, disposable replica set is used.
const database = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
await mongoose.connect(database.getUri());
const fixture = await createCampusDemo({ passwordHash: await bcrypt.hash('CampusDemo123!', 10) });
const host = express();
host.get('/demo-guide', (_req, res) => res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Campus demo</title><style>body{font:16px/1.7 system-ui;max-width:800px;margin:40px auto;padding:24px}td,th{padding:8px 20px;text-align:left;border-bottom:1px solid #ddd}table{border-collapse:collapse}a{color:#245d78}</style><h1>Campus demo</h1><p>Disposable data. All passwords: <strong>CampusDemo123!</strong></p><p>Each account has a different tutorial tomorrow (${fixture.date}) at 10:30 Cairo time. These are fictional room assignments at mapped buildings, with entrance-level directions.</p><table><tr><th>Student email</th><th>Tutorial room</th><th>Map</th></tr>${fixture.students.map(({ user, room }) => `<tr><td>${user.email}</td><td>${room}</td><td><a href="/portal-studio/index.html?page=campus-map">Sign in and test</a></td></tr>`).join('')}</table><p>Sign out between student accounts. Use Directions to tutorial, choose Gate 1 or your location, then Show full route.</p><p>TA: campus.ta@guc.edu.eg<br>Coordinator: campus.coordinator@guc.edu.eg</p><p><a href="/">Open Portal</a> · <a href="/portal-studio/index.html?page=space-reservations">Space reservations</a></p></html>`));
host.use(app);
host.use(express.static(fileURLToPath(new URL('../apps/web/dist', import.meta.url))));
const server = host.listen(Number(process.env.CAMPUS_DEMO_PORT || 3101), '127.0.0.1');
await once(server, 'listening');
console.log(`Campus demo: http://127.0.0.1:${server.address().port}/demo-guide`);
console.log('All demo passwords: CampusDemo123!; data resets on restart.');
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  await database.stop();
}
process.on('SIGINT', () => void close());
process.on('SIGTERM', () => void close());

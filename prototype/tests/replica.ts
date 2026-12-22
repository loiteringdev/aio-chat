// Spawned by process tests. Start the real authorization and Runtime stack
// on ephemeral loopback ports, without competing with the browser test host.
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { Access } from '../server/access';
import { refill } from '../server/experience';
import { fixture } from '../server/fixture';
import { readLocal } from '../server/local';
import { authorizedRuntime } from '../server/runtime';

async function listen(app: Hono) {
  const server = serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch });
  await once(server, 'listening');
  if (app === fixtureApp)
    process.on('message', (message) => {
      if (message === 'drop-agent' && 'closeAllConnections' in server) server.closeAllConnections();
    });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('No test listener');
  return `http://127.0.0.1:${addr.port}`;
}
const access = new Access(new DatabaseSync(process.argv[2]), refill);
const key = crypto.randomUUID();
const fixtureApp = fixture(key, refill.agent);
const agent = await listen(fixtureApp);
const app = new Hono();
app.route('/api', authorizedRuntime(access, `${agent}/agent`, key, refill, readLocal()));
process.send!((await listen(app)) + '/api');
process.on('disconnect', () => process.exit());

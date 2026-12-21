// Local protocol experiment only. No production session handling or external services.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { HttpAgent } from '@ag-ui/client';
import fixture from './status.json' with { type: 'json' };

process.env.COPILOTKIT_TELEMETRY_DISABLED = 'true';
const { CopilotRuntime, createCopilotRuntimeHandler } = await import('@copilotkit/runtime/v2');
const { input, events } = fixture;
const calls = [];
const server = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  calls.push({ body, headers: req.headers });
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const event of events) res.write(`data: ${JSON.stringify(event)}\n\n`);
  res.end();
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  const agent = new HttpAgent({ url: `http://127.0.0.1:${server.address().port}/agent` });
  const runtime = new CopilotRuntime({
    agents: { default: agent },
    forwardHeaders: { allow: ['x-aio-request-id'] },
    identifyUser: async () => ({ id: 'synthetic-user' }), // One local test principal.
  });
  const handler = createCopilotRuntimeHandler({ runtime, basePath: '/api' });
  const reconnect = { threadId: input.threadId, runId: 'reconnect', messages: [] };
  for (const [route, body] of [['run', input], ['connect', reconnect]]) {
    const response = await handler(new Request(`http://localhost/api/agent/default/${route}`, {
      method: 'POST', body: JSON.stringify(body),
      headers: {
        'Content-Type': 'application/json', Accept: 'text/event-stream',
        Authorization: 'Bearer synthetic', 'x-test': 'browser', 'x-aio-request-id': 'test',
      },
    }));
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/event-stream/);
    // The pinned runtime emits one JSON data line per event; replay can add snapshots.
    const stream = (await response.text()).split(/\r?\n/)
      .filter(line => line.startsWith('data:')).map(line => JSON.parse(line.slice(5)));
    assert.equal(stream[0].type, 'RUN_STARTED');
    assert.equal(stream[0].threadId, input.threadId);
    assert.equal(stream.at(-1).type, 'RUN_FINISHED');
    assert.equal(stream.at(-1).runId, input.runId);
    for (const type of ['TEXT_MESSAGE_CONTENT', 'ACTIVITY_SNAPSHOT']) {
      assert.deepEqual(stream.filter(e => e.type === type), events.filter(e => e.type === type));
    }
    console.log(`${route}: received the expected text and status activity`);
  }
  assert.equal(calls.length, 1, 'connect must not run the remote agent again');
  const { body, headers } = calls[0];
  assert.deepEqual(JSON.parse(body), input);
  assert.equal(headers['x-aio-request-id'], 'test');
  assert.equal(headers.authorization, undefined);
  assert.equal(headers['x-test'], undefined);
  console.log('One agent call; only the selected application header was forwarded.');
} finally {
  server.close();
}

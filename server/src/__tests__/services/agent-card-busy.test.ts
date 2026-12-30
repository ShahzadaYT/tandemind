import { expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { initDb } from '../../db/index.js';
import { hubChat } from '../../services/agent.js';
import { CARD_BUSY } from '../../services/engine.js';

it('goes on after a render that took the card in between, instead of ending the job', async () => {
  initDb(':memory:');
  let calls = 0;
  const hub = http.createServer((_req, res) => {
    const busy = ++calls === 1;
    res.writeHead(busy ? 503 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(busy ? { error: { message: CARD_BUSY } } : { choices: [{ message: { content: 'here' } }] }));
  }).listen(0, '127.0.0.1');
  await new Promise(r => hub.once('listening', r));
  const chat = hubChat(`http://127.0.0.1:${(hub.address() as AddressInfo).port}`, 'k');
  expect((await chat([{ role: 'user', content: 'hi' }] as never, [], { mode: 'private' } as never)).content).toBe('here');
  expect(calls).toBe(2);
  hub.close();
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request, Server } from 'node:http';
import { once } from 'node:events';
import { createExecutionStream } from '../backend/execution-stream.mjs';

const listen = async server => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
};

test('real frontend proxy forwards premature disconnects to execution streams', async t => {
  const cancelled = new Set();
  const started = [];
  const api = createServer((req, res) => {
    if (req.url === '/api/origin') {
      res.end(JSON.stringify([req.headers.host, req.headers.origin, req.headers['x-forwarded-host']]));
      return;
    }
    const stream = createExecutionStream(res);
    started.push(req.url);
    stream.signal.addEventListener('abort', () => cancelled.add(req.url));
    if (req.url.endsWith('pending')) return;
    if (req.url.endsWith('error')) return res.destroy();
    stream.start();
    if (req.url.endsWith('finish')) void stream.finish(200, {ok:true});
  });
  const upstream = await listen(api);
  process.env.DAY18_BACKEND_URL = upstream;
  process.env.PRIVATE_HTTPS_ORIGIN = 'https://fixture.invalid';
  // Use an ephemeral loopback listener even for the unmodified production entry point.
  const original = Server.prototype.listen;
  let proxy;
  Server.prototype.listen = function () {
    proxy = this;
    return original.call(this, 0, '127.0.0.1');
  };
  try { await import('../infrastructure/frontend.mjs'); } finally { Server.prototype.listen = original; }
  t.after(() => {
    for (const server of [proxy,api]) { server.closeAllConnections(); server.close(); }
  });
  if (!proxy.listening) await once(proxy,'listening');
  const base = 'http://127.0.0.1:' + proxy.address().port;
  const origin = (host, value) => new Promise((resolve, reject) => {
    const req = request(base + '/api/origin', {headers:{Host:host,Origin:value,'X-Forwarded-Host':'fixture.invalid'}}, res => {
      let text = '';
      res.on('data', chunk => text += chunk);
      res.on('end', () => resolve([res.statusCode,text]));
    });
    req.on('error',reject);
    req.end();
  });
  assert.deepEqual(await origin('fixture.invalid','https://fixture.invalid'), [200,'["localhost","http://localhost",null]']);
  for (const [host, value] of [
    ['fixture.invalid','http://fixture.invalid'],['fixture.invalid','https://other.invalid'],
    ['other.invalid','https://fixture.invalid'],['fixture.invalid:9443','https://fixture.invalid:9443'],
    ['localhost','https://fixture.invalid']
  ]) assert.equal((await origin(host,value))[0],403);
  for (const phase of ['stream','pending']) {
    const path = '/api/' + phase;
    const controller = new AbortController();
    const arrived = once(api, 'request');
    const response = fetch(base + path, {method:'POST', signal:controller.signal}).catch(e=>e);
    await arrived;
    if (phase === 'stream') assert.match(new TextDecoder().decode((await (await response).body.getReader().read()).value), /started/);
    controller.abort();
    await response;
    for(let i=0;i<100 && !cancelled.has(path);i++) await new Promise(r=>setTimeout(r,10));
    assert.ok(cancelled.has(path), 'backend must see cancellation during ' + phase);
  }
  assert.equal((await fetch(base+'/api/error')).status,502);
  assert.match(await (await fetch(base+'/api/finish')).text(), /completed/);
  assert.ok(!cancelled.has('/api/finish'));
  assert.deepEqual(started,['/api/stream','/api/pending','/api/error','/api/finish']);
});

import { createServer, request } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

const upstream = new URL(process.env.DAY18_BACKEND_URL || 'http://127.0.0.1:3018');
if (upstream.protocol !== 'http:' || upstream.username || upstream.password)
  throw new Error('Expected an internal HTTP backend URL.');
const environment = process.env.APP_ENV ?? 'STAGE';
if (!['STAGE', 'PROD'].includes(environment)) throw new Error('Invalid APP_ENV');
// Only the operator-supplied HTTPS origin may enter through the private reverse proxy.
const configured = process.env.PRIVATE_HTTPS_ORIGIN;
const privateOrigin = configured ? new URL(configured) : undefined;
if (privateOrigin && (privateOrigin.protocol !== 'https:' || configured !== privateOrigin.origin ||
    !privateOrigin.hostname.includes('.') || !/^[a-z0-9.-]+$/.test(privateOrigin.hostname))) {
  throw new Error('Expected a canonical private HTTPS origin without path or credentials');
}
const root = resolve('/app/dist');
const types = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png', '.woff2':'font/woff2' };
const frontend = createServer(async (req, res) => {
  const host=req.headers.host ?? '';
  const privateHost = privateOrigin && host === privateOrigin.host;
  if(!privateHost && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) { res.writeHead(403).end(); return; }
  if(req.headers.origin && req.headers.origin !== (privateHost ? privateOrigin.origin : `http://${host}`)) { res.writeHead(403).end(); return; }
  let url;
  try { url = new URL(req.url ?? '/', `http://${host}`); }
  catch { res.writeHead(400).end(); return; }
  if(url.pathname.startsWith('/api/')) {
    const headers={...req.headers,host:'localhost'};
    for (const key of Object.keys(headers)) {
      if (key === 'forwarded' || key.startsWith('x-forwarded-')) delete headers[key];
    }
    if(headers.origin) headers.origin='http://localhost';
    let response;
    const proxy = request({hostname:upstream.hostname,port:upstream.port || 80,path:url.pathname+url.search,method:req.method,headers}, incoming => {
      response = incoming;
      if (res.destroyed) return incoming.destroy();
      incoming.once('error', () => res.destroy());
      res.writeHead(incoming.statusCode ?? 502, incoming.headers);
      incoming.pipe(res);
    });
    res.once('close', () => {
      if (res.writableFinished) return;
      req.unpipe(proxy);
      response?.destroy();
      proxy.destroy();
    });
    proxy.once('error', () => {
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy();
      res.writeHead(502).end();
    });
    req.pipe(proxy);
    return;
  }
  if(req.method!=='GET' && req.method!=='HEAD') {res.writeHead(405).end();return;}
  let path;
  try { path=resolve(root,`.${decodeURIComponent(['/', '/mobile'].includes(url.pathname) ? '/index.html' : url.pathname)}`);
  } catch { res.writeHead(400).end(); return; }
  if(path!==root && !path.startsWith(root+sep)) {res.writeHead(403).end();return;}
  try {let data=await readFile(path);
    if (path === resolve(root, 'index.html')) {
      data = data.toString().replace('name="app-environment" content="STAGE"', 'name="app-environment" content="' + environment + '"');
      res.setHeader('Cache-Control', 'no-store');
    }
    res.writeHead(200,{'Content-Type':types[extname(path)] ?? 'application/octet-stream','X-Content-Type-Options':'nosniff'});res.end(req.method==='HEAD'?undefined:data);} catch {res.writeHead(404).end();}
});
frontend.listen(8080,'0.0.0.0');
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{frontend.close();});

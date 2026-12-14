// Isolated test helper; never imported or registered by the normal backend.
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { createChunkApprovalService, chunkApprovalRoutes } from './knowledge-chunk-approval-service.mjs';
const db = new DatabaseSync(process.argv[2]);
db.exec('PRAGMA foreign_keys=ON');
const route = chunkApprovalRoutes(createChunkApprovalService(db));
const server = createServer(async (req,res) => {
  const reply=(status,body)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(body));};
  if (!await route(req,new URL(req.url,'http://localhost').pathname,reply)) reply(404,{error:'Not found'});
});
server.listen(0,'127.0.0.1',()=>process.send?.({port:server.address().port}));
process.on('SIGTERM',()=>server.close(()=>{db.close();process.exit(0);}));

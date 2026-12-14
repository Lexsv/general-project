import { DocumentProblem } from './knowledge-extraction.mjs';
import { localUiRequest, readConfig } from './mcp-routes.mjs';

const states = new Set(['PENDING_APPROVAL', 'APPROVED', 'EXCLUDED']);
const strategies = new Set(['Fixed Size', 'Structure-based']);
const fail = (message, status = 400) => { throw new DocumentProblem(message, status); };
const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 128 && /^[\w-]+$/.test(id);

// This service and its routes are deliberately not registered by sessions.mjs.
// The caller must explicitly migrate an isolated database before constructing it.
export function createChunkApprovalService(db) {
  function scope(input, mutation = false) {
    if (!input || !validId(input.document_id) || !validId(input.batch_id) || !strategies.has(input.strategy)) fail('Invalid document, batch or strategy.');
    if (!db.prepare('SELECT 1 FROM knowledge_documents WHERE document_id=?').get(input.document_id)) fail('Document not found.', 404);
    const b = db.prepare('SELECT document_id,strategy,active,integrity FROM knowledge_batches WHERE batch_id=?').get(input.batch_id);
    if (!b) fail('Batch not found.', 404);
    if (b.document_id !== input.document_id || b.strategy !== input.strategy) fail('Document or strategy does not match batch.', 409);
    if (b.active !== 1 || b.integrity !== 'Passed') fail('Batch is retired or invalid.', 409);
    if (mutation && db.prepare("SELECT 1 FROM knowledge_batches WHERE document_id=? AND strategy=? AND status IN ('Generating','Analyzing','Validating')").get(input.document_id,input.strategy)) fail('Chunk regeneration is in progress.', 409);
    if (mutation && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='kb_index_jobs'").get() && db.prepare('SELECT 1 FROM kb_index_jobs WHERE batch_id=? AND owner IS NOT NULL').get(input.batch_id)) fail('Indexing is in progress.',409);
  }
  function list(input) {
    scope(input);
    const syncEnabled=!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='kb_approval_sync'").get();
    const rows = db.prepare(syncEnabled ? `SELECT c.chunk_id,a.state,s.owner,s.error,
      EXISTS(SELECT 1 FROM kb_index_manifest m JOIN kb_index_jobs j ON j.id=m.job WHERE m.point=c.chunk_id AND j.batch_id=c.batch_id AND j.status='Indexed' AND j.verified=j.expected) AS indexed,
      s.chunk_id AS pending FROM knowledge_chunks c LEFT JOIN knowledge_chunk_approval a USING(chunk_id)
      LEFT JOIN kb_approval_sync s USING(chunk_id) WHERE c.batch_id=? ORDER BY c.chunk_index`
      : 'SELECT c.chunk_id,a.state FROM knowledge_chunks c LEFT JOIN knowledge_chunk_approval a USING(chunk_id) WHERE c.batch_id=? ORDER BY c.chunk_index').all(input.batch_id);
    return rows.map(r => ({chunk_id:r.chunk_id,state:r.state ?? null,...(syncEnabled ? {sync:r.pending ? (r.error ? 'failed' : 'pending') : (r.state==='APPROVED' && r.indexed ? 'indexed' : 'not_indexed')} : {})}));
  }
  function read(input) {
    if (!input || !validId(input.chunk_id)) fail('Invalid chunk.');
    scope(input);
    const row = db.prepare('SELECT a.state FROM knowledge_chunks c LEFT JOIN knowledge_chunk_approval a USING(chunk_id) WHERE c.batch_id=? AND c.chunk_id=?').get(input.batch_id,input.chunk_id);
    if (!row) fail('Chunk not found in batch.', 404);
    if (!states.has(row.state)) fail('Approval state unavailable.', 409);
    return {chunk_id:input.chunk_id,state:row.state};
  }
  function counts(input) {
    const result = {PENDING_APPROVAL:0,APPROVED:0,EXCLUDED:0,unknown:0};
    for (const row of list(input)) result[states.has(row.state) ? row.state : 'unknown']++;
    return result;
  }
  function update(input, bulk = false) {
    if (!input || !states.has(input.state)) fail('Invalid approval state.');
    if (!bulk && !validId(input.chunk_id)) fail('Invalid chunk.');
    db.exec('BEGIN IMMEDIATE');
    try {
      if (bulk && input.selections !== undefined) {
        if (!strategies.has(input.strategy) || !Array.isArray(input.selections) || !input.selections.length || input.selections.length > 1000) fail('Invalid selected batches.');
        const ids = new Set(), batches = new Set(), selected = [];
        for (const group of input.selections) {
          if (!group || !validId(group.batch_id) || batches.has(group.batch_id) || !Array.isArray(group.chunk_ids) || !group.chunk_ids.length) fail('Invalid selected batches.');
          batches.add(group.batch_id);
          const scoped = {document_id:group.document_id,batch_id:group.batch_id,strategy:input.strategy};
          scope(scoped,true);
          const available = list(scoped), wanted = new Set();
          for (const id of group.chunk_ids) { if (!validId(id) || ids.has(id)) fail('Invalid selected chunks.'); ids.add(id); wanted.add(id); }
          const found = available.filter(row=>wanted.has(row.chunk_id));
          if (found.length !== wanted.size) fail('A selected chunk is not in the active batch.',409);
          selected.push(...found);
        }
        if (selected.length > 1000) fail('Too many selected chunks.');
        if (!input.expected_states || typeof input.expected_states !== 'object' || Array.isArray(input.expected_states) || Object.keys(input.expected_states).length !== selected.length || selected.some(r=>!states.has(r.state) || !states.has(input.expected_states[r.chunk_id]))) fail('Invalid expected approval states.',409);
        if (selected.some(r=>input.expected_states[r.chunk_id] !== r.state)) fail('Approval state changed. Refresh and try again.',409);
        const change=db.prepare('UPDATE knowledge_chunk_approval SET state=?,explicit=1 WHERE chunk_id=?'); let changed=0;
        for(const row of selected) { if(change.run(input.state,row.chunk_id).changes !== 1) fail('Approval state changed unexpectedly.',409); if(row.state!==input.state)changed++; }
        db.exec('COMMIT'); return {affected:selected.length,changed,state:input.state};
      }
      scope(input,true);
      if (bulk && input.chunk_ids !== undefined && (!Array.isArray(input.chunk_ids) || input.chunk_ids.length === 0 || input.chunk_ids.length > 1000 || input.chunk_ids.some(id => !validId(id)) || new Set(input.chunk_ids).size !== input.chunk_ids.length)) fail('Invalid selected chunks.');
      const available = bulk ? list(input) : [read(input)];
      const selected = bulk && input.chunk_ids !== undefined ? available.filter(row => input.chunk_ids.includes(row.chunk_id)) : available;
      if (bulk && input.chunk_ids !== undefined && selected.length !== input.chunk_ids.length) fail('A selected chunk is not in the active batch.',409);
      if (selected.some(r => !states.has(r.state))) fail('Approval state unavailable.', 409);
      if (input.expected_states !== undefined) {
        if (!input.expected_states || typeof input.expected_states !== 'object' || Array.isArray(input.expected_states) || Object.keys(input.expected_states).length !== selected.length || selected.some(r => !states.has(input.expected_states[r.chunk_id]))) fail('Invalid expected approval states.');
        if (selected.some(r => input.expected_states[r.chunk_id] !== r.state)) fail('Approval state changed. Refresh and try again.',409);
      }
      const change = db.prepare('UPDATE knowledge_chunk_approval SET state=?,explicit=1 WHERE chunk_id=?');
      let changed = 0;
      for (const row of selected) {
        if (change.run(input.state,row.chunk_id).changes !== 1) fail('Approval state changed unexpectedly.', 409);
        if (row.state !== input.state) changed++;
      }
      db.exec('COMMIT');
      return {affected:selected.length,changed,state:input.state};
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  return {read,list,counts,update:(input)=>update(input),bulk:(input)=>update(input,true)};
}

export function chunkApprovalRoutes(service) {
  const base='/api/knowledge/chunk-approval';
  return async (req,path,reply) => {
    if (!path.startsWith(base + '/')) return false;
    try {
      if (!localUiRequest(req,'knowledge')) fail('Use the local Knowledge Base interface.',403);
      if (req.method !== 'POST') fail('Method not allowed.',405);
      const body=await readConfig(req);
      const handlers={read:service.read,list:service.list,counts:service.counts,update:service.update,bulk:service.bulk};
      const action=path.slice(base.length+1);
      if (!Object.hasOwn(handlers,action)) fail('Approval route unavailable.',404);
      const result=handlers[action](body);
      reply(200,action === 'counts' ? {...result,supportsSelectedBulk:true,supportsApprovalPreconditions:true,supportsCrossBatchBulk:true} : result);
    } catch (error) {
      const status=error instanceof DocumentProblem ? error.status : error.name === 'McpProblem' ? (error.status ?? 400) : 500;
      reply(status,{error:status===500 ? 'Approval service unavailable.' : error.message});
    }
    return true;
  };
}

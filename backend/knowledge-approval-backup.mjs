import { DatabaseSync, backup } from 'node:sqlite';
import { mkdirSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { migrateChunkApproval } from './knowledge-chunk-approval.mjs';

// Backup and dry-run only: never mutates the source database or contacts providers.
export async function prepareApprovalMigration(sourcePath, backupDirectory) {
  mkdirSync(backupDirectory,{recursive:true,mode:0o700});
  const stem='approval-'+new Date().toISOString().replaceAll(/[:.]/g,'-')+'-'+randomUUID();
  const backupPath=join(backupDirectory,stem+'.sqlite'),dryRunPath=join(backupDirectory,stem+'-dry-run.sqlite');
  for (const path of [backupPath,dryRunPath]) writeFileSync(path,'',{flag:'wx',mode:0o600});
  const source=new DatabaseSync(sourcePath,{readOnly:true});
  let saved, dry;
  try {
    await backup(source,backupPath);chmodSync(backupPath,0o600);
    saved=new DatabaseSync(backupPath,{readOnly:true});
    if(saved.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('Backup integrity check failed.');
    const tables=['knowledge_documents','knowledge_batches','knowledge_chunks','kb_embedding_cache','kb_index_jobs','kb_index_manifest'];
    for(const table of tables) if(!saved.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) throw Error('Required knowledge database schema is missing.');
    const count=db=>Object.fromEntries(tables.map(table=>[table,db.prepare('SELECT count(*) AS n FROM '+table).get().n]));
    const before=count(saved);
    const orphans=saved.prepare('SELECT count(*) AS n FROM knowledge_chunks c LEFT JOIN knowledge_batches b USING(batch_id) WHERE b.batch_id IS NULL').get().n;
    const ambiguousIndexed=saved.prepare("SELECT count(*) AS n FROM knowledge_batches b JOIN kb_index_jobs j USING(batch_id) LEFT JOIN knowledge_documents d USING(document_id) WHERE b.active=1 AND j.status='Indexed' AND (b.status IS NOT 'Approved' OR b.approved_at IS NULL OR b.integrity IS NOT 'Passed' OR b.error IS NOT NULL OR d.processing_status IS NOT 'Ready')").get().n;
    const badManifest=saved.prepare("SELECT count(*) AS n FROM kb_index_jobs j JOIN knowledge_batches b USING(batch_id) WHERE b.active=1 AND j.status='Indexed' AND (j.verified<>j.expected OR (SELECT count(*) FROM kb_index_manifest m WHERE m.job=j.id)<>j.expected)").get().n;
    const badIdentity=saved.prepare(`SELECT count(*) AS n FROM kb_index_jobs j JOIN knowledge_batches b USING(batch_id)
      JOIN kb_index_manifest m ON m.job=j.id LEFT JOIN knowledge_chunks c ON c.chunk_id=m.point AND c.batch_id=b.batch_id
      WHERE b.active=1 AND j.status='Indexed' AND (c.chunk_id IS NULL OR j.source_hash<>b.source_hash OR j.document_id<>b.document_id
        OR j.strategy<>b.strategy OR m.identity<>('openai/'||j.model||'/'||j.dimensions||'/'||c.content_hash))`).get().n;
    const hasTable=name=>!!saved.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
    const indexColumns=saved.prepare('PRAGMA table_info(kb_index_jobs)').all().map(c=>c.name);
    const owners=indexColumns.includes('owner') ? saved.prepare('SELECT count(*) n FROM kb_index_jobs WHERE owner IS NOT NULL').get().n : 0;
    const pendingCleanup=hasTable('kb_regeneration_cleanup') ? saved.prepare('SELECT count(*) n FROM kb_regeneration_cleanup').get().n : 0;
    const runningEmbeddings=hasTable('kb_embedding_batch_job') ? saved.prepare("SELECT count(*) n FROM kb_embedding_batch_job WHERE status='Running'").get().n : 0;
    const singleEmbeddingLocks=hasTable('kb_single_embedding_lock') ? saved.prepare('SELECT count(*) n FROM kb_single_embedding_lock').get().n : 0;
    if(orphans || ambiguousIndexed || badManifest || badIdentity || owners || pendingCleanup || runningEmbeddings || singleEmbeddingLocks)
      throw Error(`Knowledge integrity preflight failed (orphan chunks: ${orphans}, ambiguous indexed batches: ${ambiguousIndexed}, invalid indexed manifests: ${badManifest}, invalid indexed identities: ${badIdentity}, active indexing: ${owners}, pending cleanup: ${pendingCleanup}, active embedding jobs: ${runningEmbeddings}, single embedding locks: ${singleEmbeddingLocks}).`);
    await backup(saved,dryRunPath);chmodSync(dryRunPath,0o600);
    dry=new DatabaseSync(dryRunPath);dry.exec('PRAGMA foreign_keys=ON');
    migrateChunkApproval(dry);
    const states=()=>dry.prepare('SELECT state,count(*) AS n FROM knowledge_chunk_approval GROUP BY state ORDER BY state').all().map(({state,n})=>({state,count:n}));
    const first=states();migrateChunkApproval(dry);
    if(JSON.stringify(first)!==JSON.stringify(states()))throw Error('Migration was not idempotent.');
    if(JSON.stringify(before)!==JSON.stringify(count(dry)))throw Error('Dry-run changed existing record counts.');
    if(dry.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('Dry-run integrity check failed.');
    return {backupPath,dryRunPath,before,states:first,integrity:'ok'};
  } finally { dry?.close();saved?.close();source.close(); }
}

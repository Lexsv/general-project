import { validateLexicalSchema } from "./knowledge-lexical-schema.mjs";
// Structural D21/D22 contract from a fresh isolated baseline database.
// Additive schema changes are accepted; missing required objects need explicit maintenance.
const requiredColumns = {
  "context_profiles": "id name habits is_system revision",
  "custom_functions": "id name description pseudocode",
  "history_events": "id sessionId sequence type payload",
  "invariant_audit_log": "id session_id invariant_id action previous_value new_value timestamp",
  "invariant_content_checks": "session_id content_id digest",
  "invariant_history_policies": "session_id chat_id through_sequence rules",
  "invariant_scopes": "id chat_id week3_id",
  "invariant_security_events": "id session_id chat_id turn_id invariant_id action fingerprint timestamp",
  "kb_embedding_batch_item": "job chunk_id position status error content_hash",
  "kb_embedding_batch_job": "id batch_id model status created_at updated_at started_at owner tokens unknown_usage elapsed_ms",
  "kb_chunk_fts": "text",
  "kb_lexical_rows": "id chunk_id",
  "kb_embedding_cache": "identity vector",
  "kb_embedding_dispatch": "job",
  "kb_index_estimates": "job estimated_tokens confirmed_at",
  "kb_index_jobs": "id batch_id document_id strategy model dimensions collection source_hash status expected verified uploaded requests generated reused tokens unknown_usage request_ms duration_ms rate created_at indexed_at error owner cleanup",
  "kb_index_manifest": "job point identity verified",
  "kb_vector_cleanup": "collection point document_id batch_id strategy source_hash model dimensions checked_at error",
  "kb_regeneration_cleanup": "job new_batch",
  "kb_retired_cache_hash": "new_batch hash",
  "kb_single_embedding_lock": "identity owner",
  "knowledge_batches": "batch_id document_id strategy settings status active created_at completed_at approved_at source_hash integrity error summary owner",
  "knowledge_chunk_approval": "chunk_id state explicit",
  "knowledge_chunks": "chunk_id batch_id chunk_index content_hash start_offset end_offset payload",
  "knowledge_documents": "document_id original_name content_hash source title file_name file_type mime_type file_size created_at processed_at page_count extracted_character_count normalized_character_count processing_status owner_pid validation warnings error encoding extracted_text normalized_text structure",
  "knowledge_query_history": "id started_at finished_at owner status request result",
  "mcp_connections": "id name description endpoint transport auth credential_ref revision last_success needs_refresh sync_error normalized_endpoint deletion_pending auto_scope capabilities resource_error sse_observed server_info website_url registry_version",
  "mcp_local_tool_removals": "connection_id original_name",
  "mcp_notification_retired_origins": "notification_id tool_id call_id",
  "mcp_oauth_client_cleanup": "item connection_id ref",
  "mcp_oauth_clients": "ref connection_id binding item method client_id expires",
  "mcp_oauth_status": "connection_id ref status expires_at generation scope",
  "mcp_resource_notifications": "id watch_id connection_id source_name session_id uri sequence kind received_at content read_at",
  "mcp_resource_watches": "id connection_id revision scope uri status digest sequence checked_at title description scheduled_at remote_status updated_at read_denied",
  "mcp_resources": "connection_id uri document",
  "mcp_tool_event_observations": "tool_id link_revision typed_link_revision",
  "mcp_tool_watch_revocations": "tool_id revision",
  "mcp_tool_watch_settings": "tool_id revision enabled",
  "mcp_tools": "id connection_id original_name document present",
  "mcp_watch_origins": "watch_id tool_id call_id",
  "memory_sessions": "parentId childId",
  "scheduled_occurrences": "id task_id task_revision due_at created_at started_at rejected_at rejection response result_format private_payloads reviewed_at",
  "scheduled_task_tools": "task_id connection_id tool_id connection_revision definition policy_mode approved_grants",
  "scheduled_tasks": "id review_definition instructions provider model schedule timezone enabled revision created_at updated_at next_due_at stopped pending_start deletion_state name",
  "session_facts": "sessionId facts coveredMessageId",
  "session_invariants": "id session_id rule_text rule_type enabled created_at updated_at",
  "session_mcp_connections": "session_id connection_id",
  "session_mcp_permissions": "session_id connection_id grants",
  "session_mcp_read_consents": "session_id connection_id tool_id scope_digest",
  "session_memory": "sessionId revision entries",
  "sessions": "id title createdAt requestTokenLimit contextStrategy recentMessages fullContext slidingSelected stickySelected memorySelected updatedAt",
  "sliding_sessions": "parentId childId",
  "sticky_sessions": "parentId childId",
  "week3_history_events": "id sessionId sequence type payload",
  "week3_proposal_receipts": "session_id turn_id fingerprint redacted",
  "week3_session_memory": "sessionId revision data",
  "week3_sessions": "id title createdAt updatedAt requestTokenLimit profile_id",
  "week3_topic_changes": "session_id topic_key ordinal mutation_id kind previous_value new_value status classification fact_supported change_confirmed",
  "week3_topic_evidence": "session_id topic_key ordinal message_id role archive_sequence quote assessed",
  "week3_topic_segments": "session_id segment_id run_ids",
  "week3_topics": "session_id topic_key value status revision",
  "week4_attempts": "id operation_id ordinal started ended state error",
  "week4_checkpoints": "id run_id operation_id attempt_id event at capture",
  "week4_operations": "id run_id kind provider_call_hash parent_llm_id logical_key target connection_key safety state arguments result error created ended deadline next_retry max_attempts policy_grant display",
  "week4_runs": "id task_id session_id request_id fingerprint state answer owner lease_until created updated retry_deadline error context_version",
  "worker_command_receipts": "session_id request_id fingerprint action outcome response created_at",
  "worker_events": "session_id sequence request_id action step_index payload created_at",
  "worker_seed_versions": "version",
  "worker_sessions": "id name profile_id template_id template_version template_snapshot state step_index attempt revision created_at updated_at",
  "worker_templates": "id name description rules document version created_at updated_at"
};
const requiredObjects = {
  "context_profiles_protect_general_delete": "trigger",
  "context_profiles_protect_general_update": "trigger",
  "kb_chunk_fts_insert": "trigger",
  "kb_chunk_fts_delete": "trigger",
  "kb_lexical_content": "view",
  "kb_chunk_fts_before_update": "trigger",
  "kb_chunk_fts_update": "trigger",
  "kb_busy_index_batch": "trigger",
  "kb_collect_retired_cache": "trigger",
  "kb_duplicates": "view",
  "kb_index_document_remove": "trigger",
  "kb_index_retire": "trigger",
  "kb_occurrences": "view",
  "kb_prune_retired_cache": "trigger",
  "kb_queue_regeneration_cleanup": "trigger",
  "kb_vector_retire_batch": "trigger",
  "kb_vector_retire_job": "trigger",
  "kb_vector_retire_document": "trigger",
  "kb_vector_approval_change": "trigger",
  "knowledge_chunk_approval_default": "trigger",
  "mcp_connection_identity": "trigger",
  "mcp_connection_pending_cleanup": "trigger",
  "mcp_detach_resource_watches": "trigger",
  "mcp_endpoint_insert": "trigger",
  "mcp_endpoint_update": "trigger",
  "mcp_last_watch_origin": "trigger",
  "mcp_remove_watch_setting": "trigger",
  "mcp_tool_deleted": "trigger",
  "mcp_tool_identity": "trigger",
  "mcp_tool_removed_from_catalog": "trigger",
  "scheduled_grant_removed": "trigger",
  "scheduled_tool_withdrawn": "trigger",
  "week3_sessions_profile_immutable": "trigger",
  "week3_sessions_profile_immutable_replace": "trigger",
  "worker_session_immutable": "trigger",
  "worker_session_no_replace": "trigger"
};

const requiredIndexes=[
  {name:'kb_lexical_chunk',table:'kb_lexical_rows',unique:1,columns:['chunk_id'],where:null},
  {name:'kb_active_batch',table:'knowledge_batches',unique:1,columns:['document_id','strategy'],where:'active=1'},
  {name:'kb_working_batch',table:'knowledge_batches',unique:1,columns:['document_id','strategy'],where:"status IN ('Generating','Analyzing','Validating')"},
  {name:'kb_embedding_one_batch_running',table:'kb_embedding_batch_job',unique:1,columns:['batch_id'],where:"status='Running'"},
  {name:'kb_vector_cleanup_scope',table:'kb_vector_cleanup',unique:0,columns:['document_id','strategy','batch_id'],where:null},
];
// Ignore formatting and keyword case, preserving case-sensitive SQL literals.
const predicateTokens=value=>(value.match(/'(?:''|[^'])*'|[a-zA-Z_][a-zA-Z_0-9]*|[^\s]/g)??[]).map(token=>token.startsWith("'")?token:token.toLowerCase()).join(' ');

export function validateRuntimeSchema(db) {
  validateLexicalSchema(db);
  const incompatible = detail => {
    const error = new Error('Existing database schema is incompatible (' + detail + '). Initialization or migration requires separate authorization.');
    error.code = 'D21_SCHEMA_INCOMPATIBLE';
    throw error;
  };
  const objects = new Map(db.prepare("SELECT name,type FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").all().map(row => [row.name,row.type]));
  for (const [table,names] of Object.entries(requiredColumns)) {
    if (objects.get(table) !== 'table') incompatible('required table ' + table);
    const columns = new Set(db.prepare('PRAGMA table_info("' + table + '")').all().map(column => column.name));
    for (const name of names.split(' ')) if (!columns.has(name)) incompatible('required column ' + table + '.' + name);
  }
  for (const [name,type] of Object.entries(requiredObjects)) if (objects.get(name) !== type) incompatible('required ' + type + ' ' + name);
  for(const index of requiredIndexes) {
    const actual=db.prepare('PRAGMA index_list("'+index.table+'")').all().find(row=>row.name===index.name);
    if(!actual || actual.unique!==index.unique || actual.partial!==Number(index.where!==null))incompatible('required index '+index.name);
    const columns=db.prepare('PRAGMA index_xinfo("'+index.name+'")').all().filter(row=>row.key===1);
    if(JSON.stringify(columns.map(c=>c.name))!==JSON.stringify(index.columns) || columns.some(c=>c.desc!==0||c.coll!=='BINARY'))incompatible('index columns '+index.name);
    const definition=db.prepare("SELECT sql FROM sqlite_schema WHERE type='index' AND name=?").get(index.name)?.sql??'';
    const where=definition.match(/\bWHERE\b([\s\S]*)/i)?.[1]??'';
    if(predicateTokens(where)!==predicateTokens(index.where??''))incompatible('index predicate '+index.name);
  }
  const history = db.prepare("SELECT sql FROM sqlite_schema WHERE name='history_events'").get().sql;
  if (!history.includes("'context'")) incompatible('legacy history events constraint');
  const approval = db.prepare('PRAGMA table_info(knowledge_chunk_approval)').all();
  if (!approval.some(c=>c.name==='chunk_id' && c.pk===1) || !approval.some(c=>c.name==='state' && c.notnull===1) || !approval.some(c=>c.name==='explicit' && c.notnull===1)) incompatible('chunk approval constraints');
  if (db.prepare('PRAGMA table_info(scheduled_tasks)').all().some(c=>c.name==='session_id')) incompatible('legacy scheduler ownership');
}

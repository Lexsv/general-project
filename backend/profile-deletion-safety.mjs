// SQLite identifier comparisons fold ASCII letters, not arbitrary Unicode.
const identifier = value => value.replace(/[A-Z]/g, letter => letter.toLowerCase());
const signature = (parent, onDelete, columns) => `${parent}|${onDelete}|no action|${columns}`;
const expected = {
  context_profiles: [],
  week3_sessions: [signature('context_profiles','no action','profile_id:id')],
  week3_history_events: [signature('week3_sessions','no action','sessionid:id')],
  week3_session_memory: [signature('week3_sessions','no action','sessionid:id')],
  week3_topics: [signature('week3_sessions','cascade','session_id:id')],
  week3_topic_changes: [signature('week3_topics','cascade','session_id:session_id,topic_key:topic_key')],
  week3_topic_evidence: [signature('week3_topic_changes','cascade','session_id:session_id,topic_key:topic_key,ordinal:ordinal')],
  week3_topic_segments: [signature('week3_sessions','cascade','session_id:id')],
};
const workerExpected = {
  worker_templates: [],
  worker_sessions: [signature('context_profiles','no action','profile_id:id'),signature('worker_templates','set null','template_id:id')],
  worker_events: [signature('worker_sessions','cascade','session_id:id')],
  worker_command_receipts: [signature('worker_sessions','cascade','session_id:id')],
};
const normalizeSql = sql => sql.replace(/\s+/g,' ').trim().toLowerCase();
const knownTriggers = new Map([
  ['scheduled_grant_removed', "CREATE TRIGGER scheduled_grant_removed AFTER DELETE ON scheduled_task_tools BEGIN UPDATE scheduled_tasks SET enabled=0,revision=revision+1,updated_at=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE id=OLD.task_id; END"],
  ['mcp_last_watch_origin', "CREATE TRIGGER mcp_last_watch_origin AFTER DELETE ON mcp_watch_origins BEGIN INSERT OR IGNORE INTO mcp_notification_retired_origins SELECT id,OLD.tool_id,OLD.call_id FROM mcp_resource_notifications WHERE watch_id=OLD.watch_id AND OLD.tool_id<>''; DELETE FROM mcp_resource_watches WHERE id=OLD.watch_id AND NOT EXISTS(SELECT 1 FROM mcp_watch_origins WHERE watch_id=OLD.watch_id); END"],
  ['mcp_detach_resource_watches', "CREATE TRIGGER mcp_detach_resource_watches AFTER DELETE ON session_mcp_connections BEGIN DELETE FROM mcp_resource_watches WHERE connection_id=OLD.connection_id AND scope=OLD.session_id; END"],
  ['context_profiles_protect_general_update', "CREATE TRIGGER context_profiles_protect_general_update BEFORE UPDATE ON context_profiles WHEN OLD.is_system = 1 BEGIN SELECT RAISE(ABORT, 'System profile is immutable.'); END"],
  ['context_profiles_protect_general_delete', "CREATE TRIGGER context_profiles_protect_general_delete BEFORE DELETE ON context_profiles WHEN OLD.is_system = 1 BEGIN SELECT RAISE(ABORT, 'System profile cannot be deleted.'); END"],
  ['week3_sessions_profile_immutable', "CREATE TRIGGER week3_sessions_profile_immutable BEFORE UPDATE OF profile_id ON week3_sessions WHEN NEW.profile_id IS NOT OLD.profile_id BEGIN SELECT RAISE(ABORT, 'Session profile is immutable.'); END"],
  ['week3_sessions_profile_immutable_replace', "CREATE TRIGGER week3_sessions_profile_immutable_replace BEFORE INSERT ON week3_sessions WHEN EXISTS (SELECT 1 FROM week3_sessions WHERE id=NEW.id AND profile_id IS NOT NEW.profile_id) BEGIN SELECT RAISE(ABORT, 'Session profile is immutable.'); END"],
  ['worker_session_immutable', "CREATE TRIGGER worker_session_immutable BEFORE UPDATE OF profile_id,template_snapshot,template_version ON worker_sessions WHEN NEW.profile_id IS NOT OLD.profile_id OR NEW.template_snapshot IS NOT OLD.template_snapshot OR NEW.template_version IS NOT OLD.template_version BEGIN SELECT RAISE(ABORT,'Worker session identity is immutable.'); END"],
  ['worker_session_no_replace', "CREATE TRIGGER worker_session_no_replace BEFORE INSERT ON worker_sessions WHEN EXISTS(SELECT 1 FROM worker_sessions WHERE id=NEW.id) BEGIN SELECT RAISE(ABORT,'Worker session already exists.'); END"],
].map(([name,sql]) => [name, normalizeSql(sql)]));

// Fail closed on unknown dependent tables, relationships, or triggers before any DELETE.
export function validateProfileDeletionSchema(db) {
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
  const present = new Set(tables.map(row => identifier(row.name)));
  const workers = Object.keys(workerExpected).some(name => present.has(name));
  const graph = {...expected,...(workers ? workerExpected : {})};
  if(present.has('scheduled_tasks')) Object.assign(graph,{
    scheduled_tasks:[],
    scheduled_task_tools:[
      signature('scheduled_tasks','cascade','task_id:id'),
      signature('mcp_connections','cascade','connection_id:id'),
      signature('mcp_tools','cascade','connection_id:connection_id,tool_id:id'),
    ],
    scheduled_occurrences:[signature('scheduled_tasks','cascade','task_id:id')],
  });
  if(present.has('mobile_chats')) graph.mobile_chats=[signature('week3_sessions','cascade','id:id')];
  if(present.has('week3_proposal_receipts')) graph.week3_proposal_receipts=[signature('week3_sessions','cascade','session_id:id')];
  if(present.has('week4_runs')) Object.assign(graph,{
    week4_runs:[signature('week3_sessions','cascade','session_id:id'),...(present.has('scheduled_tasks')?[signature('scheduled_tasks','cascade','task_id:id')]:[])],
    week4_operations:[signature('week4_runs','cascade','run_id:id'),signature('week4_operations','no action','parent_llm_id:id')],
    week4_attempts:[signature('week4_operations','cascade','operation_id:id')],
    week4_checkpoints:[signature('week4_runs','cascade','run_id:id')],
  });
  if(present.has('session_mcp_connections')) graph.session_mcp_connections=[
    signature('week3_sessions','cascade','session_id:id'), signature('mcp_connections','cascade','connection_id:id'),
  ];
  if(present.has('mcp_resource_watches')) Object.assign(graph,{
    mcp_resource_watches:[signature('mcp_connections','cascade','connection_id:id')],
    mcp_watch_origins:[signature('mcp_resource_watches','cascade','watch_id:id')],
    mcp_resource_notifications:[],
    mcp_notification_retired_origins:[signature('mcp_resource_notifications','cascade','notification_id:id')],
  });
  if(present.has('session_mcp_permissions')) graph.session_mcp_permissions=[
    signature('session_mcp_connections','cascade','session_id:session_id,connection_id:connection_id'),
  ];
  if(present.has('session_mcp_read_consents')) graph.session_mcp_read_consents=[
    signature('session_mcp_connections','cascade','session_id:session_id,connection_id:connection_id'),
    signature('mcp_tools','cascade','tool_id:id'),
  ];
  if(present.has('invariant_scopes')) Object.assign(graph,{
    invariant_scopes:[signature('sessions','cascade','chat_id:id'), signature('week3_sessions','cascade','week3_id:id')],
    session_invariants:[signature('invariant_scopes','cascade','session_id:id')],
    invariant_audit_log:[signature('invariant_scopes','cascade','session_id:id')],
    invariant_security_events:[signature('invariant_scopes','cascade','session_id:id')],
    invariant_history_policies:[signature('invariant_scopes','cascade','session_id:id')],
    invariant_content_checks:[signature('invariant_scopes','cascade','session_id:id')],
  });
  const protectedTables = new Set(Object.keys(graph));
  if ([...protectedTables].some(name => !present.has(name))) throw new Error('Unsupported profile deletion schema.');
  for (const {name} of tables) {
    const key=identifier(name), groups=new Map();
    for (const fk of db.prepare('SELECT * FROM pragma_foreign_key_list(?)').all(name)) {
      const rows=groups.get(fk.id) ?? []; rows.push(fk); groups.set(fk.id,rows);
    }
    const actual=[];
    for (const group of groups.values()) {
      group.sort((a,b)=>a.seq-b.seq);
      const first=group[0], parent=identifier(first.table);
      if (!protectedTables.has(key)) {
        if (protectedTables.has(parent)) throw new Error('Unsupported profile deletion dependency.');
        continue;
      }
      if (group.some(fk=>fk.to===null || identifier(fk.table)!==parent || fk.on_delete!==first.on_delete || fk.on_update!==first.on_update || fk.match!=='NONE')) throw new Error('Unsupported profile deletion dependency.');
      actual.push(`${parent}|${first.on_delete.toLowerCase()}|${first.on_update.toLowerCase()}|${group.map(fk=>`${identifier(fk.from)}:${identifier(fk.to)}`).join(',')}`);
    }
    if (protectedTables.has(key) && JSON.stringify(actual.sort())!==JSON.stringify([...graph[key]].sort())) throw new Error('Unsupported profile deletion dependency.');
  }
  const triggers=db.prepare("SELECT name,tbl_name,sql,0 AS temporary FROM sqlite_schema WHERE type='trigger' UNION ALL SELECT name,tbl_name,sql,1 AS temporary FROM sqlite_temp_schema WHERE type='trigger'").all();
  for (const trigger of triggers) {
    if (protectedTables.has(identifier(trigger.tbl_name)) && (trigger.temporary || !knownTriggers.has(identifier(trigger.name)) || !trigger.sql || knownTriggers.get(identifier(trigger.name))!==normalizeSql(trigger.sql))) throw new Error('Unsupported profile deletion trigger.');
  }
}

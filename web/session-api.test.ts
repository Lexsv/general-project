import { afterEach, expect, it, vi } from 'vitest';
import { emptySession, listSessions, createSession, renameSession } from '../shared/week3-session-api';
afterEach(() => vi.unstubAllGlobals());
it('restores metadata with empty chat history', () => {
  const state = emptySession({ id: 'saved', title: 'Planning', createdAt: 123 });
  expect(state.conversation).toEqual({ id: 'saved', title: 'Planning', startedAt: 123, requestTokenLimit: 0, contextStrategy: 'token-budget', recentMessages: 10, messageIds: [], runIds: [] });
  expect(state.messages).toEqual([]);
  expect(state.runs).toEqual([]);
  expect(state.toolExecutions).toEqual([]);
});
it('rejects unsuccessful operations instead of producing local metadata', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));
  await expect(listSessions()).rejects.toThrow('503');
  await expect(createSession()).rejects.toThrow('503');
  await expect(renameSession('saved', 'Planning')).rejects.toThrow('503');
});
it('rejects malformed list responses', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => [{ title: 'Incomplete' }] }));
  await expect(listSessions()).rejects.toThrow('Invalid session response');
});

it('requests the newest page first, then uses the saved cursor and snapshot for older turns',async()=>{
 const {loadHistoryPage}=await import('../shared/week3-session-api');
 const fetcher=vi.fn().mockResolvedValue({ok:true,json:async()=>({events:[],snapshot:100,nextBefore:20})});
 vi.stubGlobal('fetch',fetcher);
 await loadHistoryPage('saved');await loadHistoryPage('saved',20,100);
 expect(fetcher.mock.calls.map(call=>call[0])).toEqual(['/api/week3/sessions/saved/events?limit=20','/api/week3/sessions/saved/events?limit=20&before=20&snapshot=100']);
});

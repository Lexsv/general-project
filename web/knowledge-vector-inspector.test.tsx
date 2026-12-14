import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { VectorButton, VectorInspectorContent, EmbeddingScope, vectorColor, copyVector } from './knowledge-vector-inspector';
import type { StoredChunk } from '../shared/knowledge-chunk-config';
import { appConfig } from '../shared/app-config';
const chunk={chunk_id:'chunk-id',batch_id:'batch-id',chunk_index:0,file_name:'example.txt',chunking_strategy:'Fixed Size'} as StoredChunk;
describe('vector inspector',()=>{
 it('offers both generation scopes with the single chunk selected',()=>{const html=renderToStaticMarkup(<EmbeddingScope scope="single" onChange={()=>{}}/>);expect(html).toContain('This chunk only');expect(html).toContain('All missing embeddings in this document');expect(html).toMatch(/checked[^>]*value="single"|value="single"[^>]*checked/);});
 it('distinguishes verified availability, missing and unknown',()=>{
  expect(vectorColor({status:'available'})).toBe('#15803D');expect(vectorColor({status:'missing'})).toBe('#FACC15');expect(vectorColor({status:'unknown'})).toBe('#6B7280');expect(vectorColor()).toBe('#6B7280');
  const html=renderToStaticMarkup(<VectorButton chunk={chunk} model="text-embedding-3-small" status={{status:'available'}} onUpdate={()=>{}}/>);expect(html).toContain('Inspect vector for chunk 1: available');
 });
 it('copies the complete vector as JSON',async()=>{const writeText=vi.fn().mockResolvedValue(undefined);await copyVector([1,0.5,-0.75],{writeText});expect(writeText).toHaveBeenCalledWith('[1,0.5,-0.75]');});
 it('renders vector metadata and distinguishes missing from unknown',()=>{
  const view=renderToStaticMarkup(<VectorInspectorContent chunk={chunk} loading={false} detail={{status:'available',provider:'openai',model:'model',dimensions:3,vector:[1,2,3]}}/>);
  expect(view).toContain('chunk-id');expect(view).toContain('example.txt');expect(view).toContain('12');expect(view).toContain('[1,2,3]');
  expect(renderToStaticMarkup(<VectorInspectorContent chunk={chunk} loading={false} detail={{status:'missing'}}/>)).toContain('No compatible embedding');
  expect(renderToStaticMarkup(<VectorInspectorContent chunk={chunk} loading={false} detail={{status:'unknown'}}/>)).toContain('availability is unknown');
 });
 it('uses the configured application title',()=>expect(appConfig.displayTitle).toBe('RAG Knowledge Base Laboratory'));
});

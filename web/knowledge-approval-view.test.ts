import { describe, expect, it } from "vitest";
import { approvalView, ApprovalIndicator, EmbeddingIndicator, groupSelectedChunks } from "./knowledge-stored-chunks";
import type { ChunkBatch, StoredChunk } from "../shared/knowledge-chunk-config";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

describe("chunk approval scope", () => {
  const rows = [
    {chunk_id:"a",text:"Blue store"},
    {chunk_id:"b",text:"Green STORE"},
    {chunk_id:"c",text:"Other"},
    {chunk_id:"d",text:"Unknown"},
  ] as StoredChunk[];
  const states = {a:"APPROVED",b:"EXCLUDED",c:"PENDING_APPROVAL",d:null} as const;
  it("counts the whole document and filters case-insensitive content without treating unknown as approved", () => {
    const result=approvalView(rows,states,"ALL","STORE");
    expect(result.counts).toEqual({ALL:4,PENDING_APPROVAL:1,APPROVED:1,EXCLUDED:1});
    expect(result.filtered.map(c=>c.chunk_id)).toEqual(["a","b"]);
    expect(approvalView(rows,states,"EXCLUDED","").filtered.map(c=>c.chunk_id)).toEqual(["b"]);
    expect(approvalView([],{},"ALL","").counts.ALL).toBe(0);
  });
  it("exposes independent, accessible approval and embedding indicators", () => {
    for (const [state,label] of [["APPROVED","Approved"],["EXCLUDED","Excluded"],["PENDING_APPROVAL","Pending Approval"]] as const) {
      expect(renderToStaticMarkup(createElement(ApprovalIndicator,{state}))).toContain(`aria-label="${label}"`);
    }
    expect(renderToStaticMarkup(createElement(EmbeddingIndicator,{vector:{status:"available"}}))).toContain('aria-label="Compatible embedding available"');
    expect(renderToStaticMarkup(createElement(EmbeddingIndicator,{vector:{status:"missing"}}))).toContain('aria-label="Embedding unavailable"');
    expect(renderToStaticMarkup(createElement(EmbeddingIndicator,{}))).toContain('aria-label="Checking embedding availability"');
    expect(renderToStaticMarkup(createElement(EmbeddingIndicator,{vector:{status:"unknown"}}))).toContain('aria-label="Embedding availability unknown"');
  });
  it("groups only selected chunk occurrences by their original batch", () => {
    const pool=[{batch_id:"one",document_id:"first"},{batch_id:"two",document_id:"second"}] as ChunkBatch[];
    const chunks=[{chunk_id:"a",batch_id:"one"},{chunk_id:"b",batch_id:"two"},{chunk_id:"c",batch_id:"two"}] as StoredChunk[];
    expect(groupSelectedChunks(pool,chunks,["a","b"]).map(g=>[g.batch.document_id,g.chunk_ids])).toEqual([["first",["a"]],["second",["b"]]]);
  });
});

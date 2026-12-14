export interface ExplorerPoint {
  id:string; documentId:string; fileName:string; strategy:string; text:string;
  section:string|null; pages:number[]; tokenCount:number; dimensions:number;
  vector:number[]; metadata:Record<string,unknown>;
}
export interface ExplorerData { points:ExplorerPoint[]; revision:string; profile:{provider:string;model:string;dimensions:number}|null }
export type Coordinates = [number,number,number];
export function cosine(a:number[],b:number[]) {
  if(a.length!==b.length || !a.length) throw Error('Incompatible vectors');
  let dot=0,aa=0,bb=0;
  for(let i=0;i<a.length;i++){dot+=a[i]*b[i];aa+=a[i]*a[i];bb+=b[i]*b[i];}
  if(!aa||!bb)throw Error('Invalid vector');
  return Math.max(-1,Math.min(1,dot/Math.sqrt(aa*bb)));
}
export function nearest(point:ExplorerPoint, visible:ExplorerPoint[], count:number) {
  return visible.filter(p=>p.id!==point.id).map(p=>({point:p,score:cosine(point.vector,p.vector)}))
    .sort((a,b)=>b.score-a.score || a.point.id.localeCompare(b.point.id)).slice(0,count);
}
export async function loadExplorer(signal?:AbortSignal):Promise<ExplorerData>{
  const response=await fetch('/api/knowledge/explorer',{headers:{'X-Day18-UI':'knowledge'},cache:'no-store',signal});
  const result=await response.json();
  if(!response.ok)throw Error(result?.error||'Vector data unavailable.');
  return result;
}

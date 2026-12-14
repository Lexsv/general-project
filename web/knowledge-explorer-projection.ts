import { UMAP } from 'umap-js';
import type { Coordinates, ExplorerPoint } from './knowledge-explorer-data';
import { cosine } from './knowledge-explorer-data';
// A fixed seed and stable input order keep identical source vectors reproducible.
export function projectVectors(points:ExplorerPoint[]):Coordinates[] {
  if(points.length===0)return [];
  if(points.length===1)return [[0,0,0]];
  if(points.length===2)return [[-1,0,0],[1,0,0]];
  let seed=0x3d45af21;
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  const umap=new UMAP({nComponents:3,nNeighbors:Math.min(15,points.length-1),random,distanceFn:(a,b)=>1-cosine(a,b)});
  const projection=umap.fit(points.map(p=>p.vector));
  if(projection.some(row=>row.length!==3 || row.some(v=>!Number.isFinite(v)))) throw Error('Projection failed.');
  const center=[0,1,2].map(i=>projection.reduce((s,p)=>s+p[i],0)/projection.length);
  const centered=projection.map(row=>row.map((v,i)=>v-center[i]));
  const range=Math.max(...centered.flat().map(Math.abs));
  const scale=range>0?4/range:1;
  return centered.map(row=>[row[0]*scale,row[1]*scale,row[2]*scale]);
}

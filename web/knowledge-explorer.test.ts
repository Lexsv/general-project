import { describe, expect, it } from 'vitest';
import { cosine, nearest, type ExplorerPoint } from './knowledge-explorer-data';
import { projectVectors } from './knowledge-explorer-projection';
const point = (id:string, vector:number[]):ExplorerPoint => ({id, vector, documentId:id, fileName:id, strategy:'Fixed Size', text:'', section:null, pages:[], tokenCount:0, dimensions:vector.length, metadata:{}});
describe('vector explorer', () => {
  it('uses original vectors for cosine neighbors and excludes hidden points', () => {
    const a=point('a',[1,0,0]), b=point('b',[1,1,0]), c=point('c',[-1,0,0]);
    expect(cosine(a.vector,b.vector)).toBeCloseTo(Math.SQRT1_2);
    expect(nearest(a,[a,c,b],2).map(n=>n.point.id)).toEqual(['b','c']);
    expect(nearest(a,[a,c],5).map(n=>n.point.id)).toEqual(['c']);
    expect(()=>cosine([1],[1,2])).toThrow();
  });
  it('projects reproducibly and handles small collections', () => {
    const points=[point('a',[1,0,0]),point('b',[0,1,0]),point('c',[0,0,1]),point('d',[1,1,0]),point('e',[0,1,1])];
    expect(projectVectors(points)).toEqual(projectVectors(points));
    expect(projectVectors([])).toEqual([]);
    expect(projectVectors(points.slice(0,1))).toEqual([[0,0,0]]);
    expect(projectVectors(points.slice(0,2))).toHaveLength(2);
  });
});

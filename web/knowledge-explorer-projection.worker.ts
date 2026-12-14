import { projectVectors } from './knowledge-explorer-projection';
import type { ExplorerPoint } from './knowledge-explorer-data';
self.onmessage=(event:MessageEvent<ExplorerPoint[]>)=>{
  try {self.postMessage({coordinates:projectVectors(event.data)});}
  catch {self.postMessage({error:'Could not project this index. Check that its vectors are compatible.'});}
};

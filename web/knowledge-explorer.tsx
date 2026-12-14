import { useEffect, useMemo, useState } from 'react';
import { Alert, Box, Button, Checkbox, FormControlLabel, MenuItem, Paper, Slider, Stack, TextField, Typography } from '@mui/material';
import { ExplorerScene } from './knowledge-explorer-scene';
import { loadExplorer, nearest, type Coordinates, type ExplorerData } from './knowledge-explorer-data';
const projectionCache = new Map<string,Coordinates[]>();
export function KnowledgeExplorer({indexRevision}:{indexRevision:string}){
 const [data,setData]=useState<ExplorerData>();
 const [coordinates,setCoordinates]=useState<Coordinates[]>();
 const [error,setError]=useState(''),[loading,setLoading]=useState(true),[reload,setReload]=useState(0);
 const [fixed,setFixed]=useState(true),[structured,setStructured]=useState(true),[documentId,setDocumentId]=useState('all'),[grid,setGrid]=useState(true),[connections,setConnections]=useState(true),[neighborCount,setNeighborCount]=useState(5),[spacing,setSpacing]=useState(1),[reset,setReset]=useState(0),[hover,setHover]=useState<string|null>(null),[selected,setSelected]=useState<string|null>(null);
 useEffect(()=>{const ctrl=new AbortController();let worker:Worker|undefined;setLoading(true);setError('');setCoordinates(undefined);
  loadExplorer(ctrl.signal).then(result=>{
    if(ctrl.signal.aborted)return;
    result.points.sort((a,b)=>a.id.localeCompare(b.id));setData(result);setHover(null);setSelected(null);
    const cached=projectionCache.get(result.revision);
    if(cached){setCoordinates(cached);setLoading(false);return;}
    if(!result.points.length){setCoordinates([]);setLoading(false);return;}
    worker=new Worker(new URL('./knowledge-explorer-projection.worker.ts',import.meta.url),{type:'module'});
    worker.onmessage=e=>{if(ctrl.signal.aborted)return; if(e.data.error){setError(e.data.error);setLoading(false);return;}projectionCache.clear();projectionCache.set(result.revision,e.data.coordinates);setCoordinates(e.data.coordinates);setLoading(false);worker?.terminate();};
    worker.onerror=()=>{if(!ctrl.signal.aborted){setError('Projection worker could not complete.');setLoading(false);}};
    worker.postMessage(result.points);
  }).catch(e=>{if(!ctrl.signal.aborted){setError(e instanceof Error?e.message:'Unable to load vectors.');setLoading(false);}});
  return ()=>{ctrl.abort();worker?.terminate();};
 },[reload,indexRevision]);
 const positions=useMemo(()=>new Map(data?.points.map((p,i)=>[p.id,coordinates?.[i]??[0,0,0] as Coordinates])??[]),[data,coordinates]);
 const visible=useMemo(()=>data?.points.filter(p=>(p.strategy==='Fixed Size'?fixed:structured)&&(documentId==='all'||p.documentId===documentId))??[],[data,fixed,structured,documentId]);
 const focused=visible.find(p=>p.id===(hover??selected));
 const neighbors=useMemo(()=>focused?nearest(focused,visible,neighborCount):[],[focused,visible,neighborCount]);
 const docs=[...new Map((data?.points??[]).map(p=>[p.documentId,p.fileName])).entries()].sort((a,b)=>a[1].localeCompare(b[1]));
 const info=focused&&positions.get(focused.id);
 return <Paper variant="outlined" sx={{p:{xs:1.5,md:2},bgcolor:'#1b2638',color:'#e2e8f0'}}><Stack spacing={1.5}>
  <Box><Typography variant="h5">RAG · Vector Explorer</Typography><Typography variant="body2" sx={{color:'#b7c7da'}}>Exploratory UMAP projection · drag to rotate · scroll to zoom · right-drag to pan. Projected distance is not exact semantic similarity.</Typography></Box>
  <Stack direction="row" gap={1} flexWrap="wrap" alignItems="center">
   <FormControlLabel control={<Checkbox sx={{color:'#818cf8','&.Mui-checked':{color:'#818cf8'}}} checked={fixed} onChange={(_,v)=>setFixed(v)}/>} label="Fixed Size"/>
   <FormControlLabel control={<Checkbox sx={{color:'#2dd4bf','&.Mui-checked':{color:'#2dd4bf'}}} checked={structured} onChange={(_,v)=>setStructured(v)}/>} label="Structure-based"/>
   <FormControlLabel control={<Checkbox checked={grid} onChange={(_,v)=>setGrid(v)} sx={{color:'#b7c7da'}}/>} label="3D grid"/>
   <FormControlLabel control={<Checkbox checked={connections} onChange={(_,v)=>setConnections(v)} sx={{color:'#b7c7da'}}/>} label="Connections"/>
   <Button color="inherit" variant="outlined" onClick={()=>setReset(v=>v+1)}>Reset view</Button><Button color="inherit" onClick={()=>setReload(v=>v+1)}>Refresh index</Button>
  </Stack>
  <Stack direction={{xs:'column',sm:'row'}} gap={2} alignItems={{sm:'center'}} sx={{'& .MuiInputBase-root':{color:'#e2e8f0'},'& .MuiInputLabel-root':{color:'#c3d0df'},'& fieldset':{borderColor:'#71839a'},'& .MuiSvgIcon-root':{color:'#c3d0df'}}}>
   <TextField select size="small" label="Document" value={documentId} onChange={e=>setDocumentId(e.target.value)} sx={{minWidth:220}}><MenuItem value="all">All documents</MenuItem>{docs.map(([id,name])=><MenuItem key={id} value={id}>{name}</MenuItem>)}</TextField>
   <TextField select size="small" label="Neighbors" value={neighborCount} onChange={e=>setNeighborCount(Number(e.target.value))} sx={{minWidth:110}}>{[1,3,5,10,20].map(n=><MenuItem key={n} value={n}>{n}</MenuItem>)}</TextField>
   <Box sx={{minWidth:170}}><Typography variant="caption">Point spacing · {spacing.toFixed(1)}×</Typography><Slider aria-label="Point spacing" min={.5} max={2} step={.1} value={spacing} onChange={(_,v)=>setSpacing(v as number)}/></Box>
   <Typography variant="body2">{data?.points.length??0} indexed · {visible.length} visible{data?.profile?' · '+data.profile.model+' · '+data.profile.dimensions+' dimensions':''}</Typography>
  </Stack>
  {loading&&<Alert severity="info">Loading verified vectors and calculating the projection…</Alert>}
  {error&&<Alert severity="error" action={<Button onClick={()=>setReload(v=>v+1)}>Retry</Button>}>{error}</Alert>}
  {!loading&&!error&&data&&!data.points.length&&<Alert severity="info">No active, approved and verified indexed chunks are available.</Alert>}
  {!loading&&!error&&data&&coordinates&&data.points.length>0&&<ExplorerScene points={visible} positions={positions} highlight={focused?.id??null} neighbors={neighbors.map(n=>n.point.id)} grid={grid} connections={connections} spacing={spacing} reset={reset} onHover={setHover} onSelect={id=>setSelected(id||null)}/>}
  <Box aria-live="polite" sx={{minHeight:64,overflowWrap:'anywhere'}}>{focused&&info?<><Typography variant="subtitle2">{focused.id} · {focused.fileName} · {focused.strategy} · {focused.tokenCount} estimated tokens</Typography><Typography variant="body2">Projected coordinates (before visual spacing): X {info[0].toFixed(3)} · Y {info[1].toFixed(3)} · Z {info[2].toFixed(3)}</Typography><Typography variant="caption">Nearest visible vectors by original-space cosine similarity · {neighbors.map(n=>n.point.id+' ('+n.score.toFixed(3)+')').join(' · ')||'None'}</Typography></>:<Typography variant="body2">Hover or select a chunk to inspect its nearest visible neighbors. Connections show vector similarity, not verified relationships.</Typography>}</Box>
  {selected&&data?.points.find(p=>p.id===selected)&&(()=>{const p=data.points.find(x=>x.id===selected)!;return <Box sx={{bgcolor:'#101827',borderRadius:1,p:2,overflowWrap:'anywhere'}}><Typography variant="h6">Selected chunk · {p.fileName}</Typography><Typography variant="body2" sx={{whiteSpace:'pre-wrap',my:1}}>{p.text}</Typography><Typography variant="caption">{p.strategy} · {p.dimensions} original dimensions · {p.section??'No section'} {p.pages.length?'· Pages '+p.pages.join(', '):''}</Typography><Typography variant="body2">Nearest visible vectors: {nearest(p,visible,neighborCount).map(n=>n.point.id+" ("+n.score.toFixed(3)+")").join(" · ")||"None"}</Typography><details><summary>Original embedding values</summary><Typography component="pre" sx={{whiteSpace:'pre-wrap',maxHeight:240,overflow:'auto',fontSize:11}}>{p.vector.join(', ')}</Typography></details><details><summary>Chunk metadata</summary><Typography component="pre" sx={{whiteSpace:'pre-wrap',maxHeight:240,overflow:'auto',fontSize:11}}>{JSON.stringify(p.metadata,null,2)}</Typography></details></Box>})()}
 </Stack></Paper>;
}

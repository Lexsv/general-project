import { Canvas, ThreeEvent } from '@react-three/fiber';
import { Html, Line, OrbitControls } from '@react-three/drei';
import { Box } from '@mui/material';
import type { Coordinates, ExplorerPoint } from './knowledge-explorer-data';
const colors=['#f87171','#4ade80','#60a5fa'];
function Axis({axis}:{axis:0|1|2}) {
 const point=(n:number):Coordinates=>axis===0?[n,0,0]:axis===1?[0,n,0]:[0,0,n];
 return <group><Line points={[point(-5),point(5)]} color={colors[axis]} lineWidth={1.5}/>
  {[-4,-2,0,2,4].map(n=><group key={n} position={point(n)}><mesh><sphereGeometry args={[.035,8,6]}/><meshBasicMaterial color={colors[axis]}/></mesh><Html center distanceFactor={11} style={{pointerEvents:'none',fontSize:11,color:colors[axis]}}>{n}</Html></group>)}
  <Html position={point(5.3)} center distanceFactor={11} style={{pointerEvents:'none',color:colors[axis],fontWeight:700}}>{['X','Y','Z'][axis]}</Html></group>;
}
function Planes(){return <group>{([0,1,2] as const).map(a=><group key={a} rotation={a===0?[0,0,0]:a===1?[Math.PI/2,0,0]:[0,0,Math.PI/2]}><gridHelper args={[10,10,'#7187a3','#43546c']} material-transparent material-opacity={.28}/><mesh rotation={[-Math.PI/2,0,0]}><planeGeometry args={[10,10]}/><meshBasicMaterial color="#7798bb" transparent opacity={.035} depthWrite={false} side={2}/></mesh></group>)}</group>}
export function ExplorerScene({points,positions,highlight,neighbors,grid,connections,spacing,reset,onHover,onSelect}:{points:ExplorerPoint[];positions:Map<string,Coordinates>;highlight:string|null;neighbors:string[];grid:boolean;connections:boolean;spacing:number;reset:number;onHover:(id:string|null)=>void;onSelect:(id:string)=>void}){
 const pos=(id:string):Coordinates=>{const p=positions.get(id)!;return [p[0]*spacing,p[1]*spacing,p[2]*spacing]};
 return <Box sx={{height:{xs:420,md:'65vh'},minHeight:420,bgcolor:'#101827',borderRadius:1,overflow:'hidden'}} aria-label="Interactive three-dimensional vector projection">
  <Canvas key={reset} camera={{position:[8,7,11],fov:48}} onPointerMissed={()=>onSelect('')}><color attach="background" args={['#101827']}/><ambientLight intensity={1}/><Axis axis={0}/><Axis axis={1}/><Axis axis={2}/>{grid&&<Planes/>}
   {connections&&highlight&&positions.has(highlight)&&neighbors.filter(id=>positions.has(id)).map(id=><Line key={id} points={[pos(highlight),pos(id)]} color="#facc15" transparent opacity={.8} lineWidth={1.5}/>)}
   {points.map(p=><mesh key={p.id} position={pos(p.id)} onPointerOver={(e:ThreeEvent<PointerEvent>)=>{e.stopPropagation();onHover(p.id)}} onPointerOut={()=>onHover(null)} onClick={(e:ThreeEvent<MouseEvent>)=>{e.stopPropagation();onSelect(p.id)}}><sphereGeometry args={[p.id===highlight?.13:neighbors.includes(p.id)?.09:.065,10,8]}/><meshBasicMaterial color={p.id===highlight||neighbors.includes(p.id)?'#facc15':p.strategy==='Fixed Size'?'#818cf8':'#2dd4bf'}/></mesh>)}
   <OrbitControls key={reset} makeDefault enablePan enableZoom enableRotate/>
  </Canvas></Box>;
}

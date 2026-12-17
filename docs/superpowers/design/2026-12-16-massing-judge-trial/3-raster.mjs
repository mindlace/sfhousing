import fs from 'fs';
const {ex,boxes,near}=JSON.parse(fs.readFileSync('ex.json'));
const C=3, polys=g=>polys0(g).filter(p=>p[0]?.length>2), polys0=g=>g.type==='Polygon'?[g.coordinates]:g.type==='MultiPolygon'?g.coordinates:g.type==='GeometryCollection'?g.geometries.flatMap(polys0):[];
const inRing=(p,r)=>{let k=false;for(let i=0,j=r.length-1;i<r.length;j=i++){const[a,b]=r[i],[c,d]=r[j];if((b>p[1])!==(d>p[1])&&p[0]<(c-a)*(p[1]-b)/(d-b)+a)k=!k;}return k;};
const inP=(p,ps)=>ps.some(q=>inRing(p,q[0])&&!q.slice(1).some(h=>inRing(p,h)));
const bb=ps=>{let b=[1e9,1e9,-1e9,-1e9];for(const q of ps)for(const[x,y]of q[0]){b[0]=Math.min(b[0],x);b[1]=Math.min(b[1],y);b[2]=Math.max(b[2],x);b[3]=Math.max(b[3],y);}return b;};
const nb=near.map(n=>{const p=polys(n.gj);return{id:n.id,p,b:bb(p)}});
const by={};for(const b of boxes)(by[b.id]??=[]).push({...b,p:polys(b.gj)});
const sa=r=>r.reduce((s,[x,y],i)=>{const[a,b]=r[(i+1)%r.length];return s+x*b-a*y},0)/2;
const out=[];let skip={};const no=k=>{skip[k]=(skip[k]||0)+1};
for(const e of ex){
  if(!by[e.id]){no('nobox');continue} if(e.a>20000){no('big');continue} if(e.a<120){no('tiny');continue}
  let P=polys(e.gj).sort((a,b)=>Math.abs(sa(b[0]))-Math.abs(sa(a[0]))); const ring=P[0][0].slice(0,-1), ccw=sa(ring)>0;
  const bx=bb(P), L=nb.filter(n=>n.id!==e.id&&n.b[0]<bx[2]+12&&n.b[2]>bx[0]-12&&n.b[1]<bx[3]+12&&n.b[3]>bx[1]-12);
  const isSt=p=>!inP(p,P)&&!L.some(n=>inP(p,n.p));
  const edges=ring.map((a,i)=>{const b=ring[(i+1)%ring.length],l=Math.hypot(b[0]-a[0],b[1]-a[1]);let n=[(b[1]-a[1])/l,(a[0]-b[0])/l];if(!ccw)n=[-n[0],-n[1]];
    let s=0;for(const t of[.2,.5,.8])if([2.5,5].every(d=>isSt([a[0]+(b[0]-a[0])*t+n[0]*d,a[1]+(b[1]-a[1])*t+n[1]*d])))s++;return{a,b,l,n,st:l>1&&s>=2}});
  const se=edges.filter(x=>x.st); if(!se.length){no('nostreet');continue}
  // front = direction with the most street length
  let best=null;for(const x of se){const t=se.filter(y=>y.n[0]*x.n[0]+y.n[1]*x.n[1]>.95).reduce((s,y)=>s+y.l,0);if(!best||t>best.t)best={t,n:x.n}}
  const n=best.n, v=[-n[0],-n[1]], u=[-v[1]*-1,v[0]*-1]; // v into the lot, u along the street
  const U=[v[1],-v[0]];
  const loc=p=>[p[0]*U[0]+p[1]*U[1],p[0]*v[0]+p[1]*v[1]];
  const R=ring.map(loc), m=[Math.min(...R.map(p=>p[0])),Math.min(...R.map(p=>p[1]))], M=[Math.max(...R.map(p=>p[0])),Math.max(...R.map(p=>p[1]))];
  const nx=Math.max(2,Math.round((M[0]-m[0])/C)), ny=Math.max(2,Math.round((M[1]-m[1])/C)), cx=(M[0]-m[0])/nx, cy=(M[1]-m[1])/ny;
  const h=[],ds=[],dl=[]; let built=0,inl=0,fa=0;
  const segD=(p,x)=>{const dx=x.b[0]-x.a[0],dy=x.b[1]-x.a[1],t=Math.max(0,Math.min(1,((p[0]-x.a[0])*dx+(p[1]-x.a[1])*dy)/(x.l*x.l)));return Math.hypot(p[0]-x.a[0]-t*dx,p[1]-x.a[1]-t*dy)};
  const sh=edges.filter(x=>!x.st);
  for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){const a=m[0]+(i+.5)*cx,b=m[1]+(j+.5)*cy,p=[a*U[0]+b*v[0],a*U[1]+b*v[1]];
    if(!inP(p,P)){h.push(-1);ds.push(0);dl.push(0);continue}inl++;let z=0;for(const q of by[e.id])if(q.height_m>z&&inP(p,q.p))z=q.height_m;const s=z<2.4?0:Math.max(1,Math.round((z-1.2)/3.1));h.push(s);if(s){built++;fa+=s}
    ds.push(Math.round(Math.min(...se.map(x=>segD(p,x)))));dl.push(sh.length?Math.round(Math.min(...sh.map(x=>segD(p,x)))):99)}
  if(!inl){no('empty');continue}
  out.push({id:e.id,units:e.units,yr:e.built_min,a:Math.round(e.a),nx,ny,cx:+cx.toFixed(2),cy:+cy.toFixed(2),h,ds,dl,cov:+(built/inl).toFixed(2),st:e.stories,fa:Math.round(fa*cx*cy),ring:R.map(p=>[+(p[0]-m[0]).toFixed(1),+(p[1]-m[1]).toFixed(1)]),corner:se.some(x=>Math.abs(x.n[0]*n[0]+x.n[1]*n[1])<.5)});
}
fs.writeFileSync('ras.json',JSON.stringify(out));
const med=a=>{a=[...a].sort((x,y)=>x-y);return a.length?a[Math.floor(a.length/2)]:null};
console.log('kept',out.length,'skipped',skip);
console.log('gross m2 per home (p25/50/75) by units');
for(const[a,b]of[[3,9],[10,29],[30,99],[100,999]]){const s=out.filter(o=>o.units>=a&&o.units<=b&&o.cov>.15),g=s.map(o=>o.fa/o.units).sort((x,y)=>x-y);
 const lev=s.map(o=>new Set(o.h.filter(z=>z>0)).size), court=s.filter(o=>{ // open cells fully enclosed or rear yards
   let c=0;o.h.forEach((z,q)=>{if(z===0&&o.ds[q]>6)c++});return c/o.h.filter(z=>z>=0).length>.12}).length;
 console.log(`${a}-${b} n=${s.length} m2/home ${g[Math.floor(g.length*.25)]}`.slice(0,40),med(g)?.toFixed(0),g[Math.floor(g.length*.75)]?.toFixed(0),'coverage',med(s.map(o=>o.cov)),'height levels',med(lev),'open behind street >12%:',(court/s.length*100).toFixed(0)+'%','max stories med',med(s.map(o=>Math.max(...o.h))))}
console.log('share of cells built by distance from street (m)');
for(const[a,b]of[[3,9],[10,29],[30,99],[100,999]]){const s=out.filter(o=>o.units>=a&&o.units<=b&&o.cov>.15);const r=[];for(let d=0;d<48;d+=6){let t=0,k=0;for(const o of s)o.h.forEach((z,q)=>{if(z>=0&&o.ds[q]>=d&&o.ds[q]<d+6){t++;if(z)k++}});r.push(t>40?(k/t).toFixed(2):'-')}console.log(`${a}-${b}`,r.join(' '))}

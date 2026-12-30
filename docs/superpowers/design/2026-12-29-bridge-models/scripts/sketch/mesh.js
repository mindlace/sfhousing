// THROWAWAY mesh builder. 15 floats a vertex: pos3 normal3 off3 r kind col grad par spare
const K={solid:0,cable:1,rope:2,truss:3,brace:4}, C={bridge:0,deck:1,road:2,land:3,water:4};
const V={sub:(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]],add:(a,b,k=1)=>[a[0]+b[0]*k,a[1]+b[1]*k,a[2]+b[2]*k],
 cross:(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],dot:(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2],
 mul:(a,k)=>[a[0]*k,a[1]*k,a[2]*k],norm:a=>{const l=Math.hypot(...a)||1;return[a[0]/l,a[1]/l,a[2]/l]}};
class Mesh{
 constructor(){this.d=[];this.ropes=[];this.counts={};this.part='?';this.lines=[];this.ropeN=0}
 v(p,n,off=[0,0,0],r=1e6,kind=0,col=0,grad=1,par=0){(kind===2?this.ropes:this.d).push(...p,...n,...off,r,kind,col,grad,par,0)}
 tri(a,b,c,o={}){const n=V.norm(V.cross(V.sub(b,a),V.sub(c,a)));for(const p of[a,b,c])this.v(p,n,undefined,undefined,0,o.col||0,o.grad??1);this.count(1)}
 count(n){this.counts[this.part]=(this.counts[this.part]||0)+n}
 quad(a,b,c,d,o){this.tri(a,b,c,o);this.tri(a,c,d,o)}
 loft(r0,r1,o={}){const n=r0.length;for(let i=0;i<n;i++){const j=(i+1)%n;this.quad(r0[i],r0[j],r1[j],r1[i],o)}
  if(o.top!==false)this.cap(r1,false,o);if(o.bottom)this.cap(r0,true,o)}
 cap(r,flip,o={}){const ix=r.map((_,i)=>i);const A=(a,b,c)=>(r[b][0]-r[a][0])*(r[c][1]-r[a][1])-(r[b][1]-r[a][1])*(r[c][0]-r[a][0]);
  let g=0;while(ix.length>2&&g++<500){let ok=false;for(let k=0;k<ix.length;k++){const a=ix[(k+ix.length-1)%ix.length],b=ix[k],c=ix[(k+1)%ix.length];if(A(a,b,c)<=1e-9){if(Math.abs(A(a,b,c))<1e-9){ix.splice(k,1);ok=true;break}continue}
   if(ix.some(q=>q!==a&&q!==b&&q!==c&&A(a,b,q)>-1e-9&&A(b,c,q)>-1e-9&&A(c,a,q)>-1e-9))continue;
   flip?this.tri(r[a],r[c],r[b],o):this.tri(r[a],r[b],r[c],o);ix.splice(k,1);ok=true;break}if(!ok)break}}
 taper(a,z0,b,z1,o){const f=([x0,x1,y0,y1],z)=>{if(x0>x1)[x0,x1]=[x1,x0];if(y0>y1)[y0,y1]=[y1,y0];return[[x0,y0,z],[x1,y0,z],[x1,y1,z],[x0,y1,z]]};this.loft(f(a,z0),f(b,z1),o)}
 box(x0,x1,y0,y1,z0,z1,o){this.taper([x0,x1,y0,y1],z0,[x0,x1,y0,y1],z1,o)}
 prism(pts,z0,z1,o){this.loft(pts.map(p=>[p[0],p[1],z0]),pts.map(p=>[p[0],p[1],z1]),o)}
 // polygon in (y,z), extruded over x0..x1
 extrudeX(poly,x0,x1,o={}){let a=0;for(let i=0;i<poly.length;i++){const p=poly[i],q=poly[(i+1)%poly.length];a+=p[0]*q[1]-q[0]*p[1]}if(a<0)poly=[...poly].reverse();
  const n=poly.length;for(let i=0;i<n;i++){const p=poly[i],q=poly[(i+1)%n];this.quad([x1,...p],[x0,...p],[x0,...q],[x1,...q],o)}
  const S=new Mesh();S.part='t';S.cap(poly.map(p=>[p[0],p[1],0]),false);for(let i=0;i<S.d.length;i+=45){const t=[0,15,30].map(k=>[S.d[i+k],S.d[i+k+1]]);this.tri(...t.map(p=>[x1,...p]),o);this.tri(...[t[0],t[2],t[1]].map(p=>[x0,...p]),o)}}
 // rectangular bar, w across (horizontal), h the other way; widened about its axis
 bar(A,B,w,h,kind,o={}){const t=V.norm(V.sub(B,A));let up=o.up||[0,0,1];if(Math.abs(V.dot(t,up))>.99)up=o.up2||[1,0,0];const s=V.norm(V.cross(t,up)),u=V.cross(s,t);
  const r=Math.min(w,h)/2,cs=[[1,1],[-1,1],[-1,-1],[1,-1]].map(([a,b])=>V.add(V.mul(s,a*w/2),u,b*h/2)),ns=[u,V.mul(s,-1),V.mul(u,-1),s];
  const put=(c,off,n)=>this.v(V.add(c,off),n,off,r,kind,o.col||0,1,o.par||0);
  for(let i=0;i<4;i++){const a=cs[i],b=cs[(i+1)%4],n=ns[i];for(const[c,f]of[[A,a],[B,b],[A,b],[A,a],[B,a],[B,b]])put(c,f,n)}
  let k=8;if(o.caps)for(const[c,n]of[[A,V.mul(t,-1)],[B,t]])for(const z of[[0,1,2],[0,2,3]]){for(const e of z)put(c,cs[e],n);k++}
  this.count(k)}
 // n-sided tube with smooth normals along a list of centres
 tube(ps,rad,kind,n=6,o={}){const fr=ps.map((p,i)=>{const t=V.norm(V.sub(ps[Math.min(i+1,ps.length-1)],ps[Math.max(i-1,0)]));const s=V.norm(V.cross(t,[0,0,1]));return[s,V.cross(s,t)]});
  const nr=(i,k)=>{const a=(k+.5)*2*Math.PI/n;return V.add(V.mul(fr[i][0],Math.cos(a)),fr[i][1],Math.sin(a))};
  for(let i=0;i+1<ps.length;i++)for(let k=0;k<n;k++)for(const[a,b]of[[i,k],[i+1,k],[i+1,k+1],[i,k],[i+1,k+1],[i,k+1]]){const m=nr(a,b),off=V.mul(m,rad);this.v(V.add(ps[a],off),m,off,rad,kind,o.col||0,1)}
  this.count((ps.length-1)*n*2);if(kind===1)this.lines.push(ps)}
 rope(A,B,w){this.bar(A,B,w,w,K.rope,{par:this.ropeN&1})}
}
const lerpT=(t,x)=>{if(x<=t[0][0])return t[0][1];for(let i=1;i<t.length;i++)if(x<=t[i][0]){const a=t[i-1],b=t[i];return b[0]===a[0]?b[1]:a[1]+(b[1]-a[1])*(x-a[0])/(b[0]-a[0])}return t.at(-1)[1]};
const sym=f=>{f(1);f(-1)};
// a group of four ropes is one square bar as wide as the four side by side: the same share of a pixel
const ROPE={gg:4*.068,bb:4*.057};

function slab(M,P,us,half,zt,th=1.5,road=null){const f=us.map(u=>{const z=zt(u);return[P(u,half,z),P(u,-half,z),P(u,-half,z-th),P(u,half,z-th)]});
 for(let i=0;i+1<us.length;i++){const a=f[i],b=f[i+1];M.quad(a[1],b[1],b[0],a[0],{col:C.deck});M.quad(a[2],b[2],b[1],a[1],{col:C.deck,grad:0});M.quad(b[3],a[3],a[0],b[0],{col:C.deck,grad:0});M.quad(a[3],b[3],b[2],a[2],{col:C.deck});
  if(road){const p=M.part;M.part='road paint (the map draws it now)';const q=[us[i],us[i+1]].map(u=>[P(u,road,zt(u)+.12),P(u,-road,zt(u)+.12)]);M.quad(q[0][1],q[1][1],q[1][0],q[0][0],{col:C.road});M.part=p}}}
const steps=(a,b,s)=>{const n=Math.max(1,Math.round((b-a)/s));return Array.from({length:n+1},(_,i)=>a+(b-a)*i/n)};
// Warren truss with posts: nodes [u, isTop]
function truss(M,name,P,nodes,v,zt,zb,s){for(const sv of[v,-v]){const T=u=>P(u,sv,zt(u)),B=u=>P(u,sv,zb(u));
  const ch=nodes.filter((_,i)=>i%2===0||i===nodes.length-1);
  M.part=name+' chords';for(let i=0;i+1<ch.length;i++){M.bar(T(ch[i][0]),T(ch[i+1][0]),s.w,s.ht,K.truss);M.bar(B(ch[i][0]),B(ch[i+1][0]),s.w,s.hb,K.truss)}
  M.part=name+' posts';for(const[u]of nodes)M.bar(B(u),T(u),s.pw||s.w,s.p,K.truss,{up2:[1,0,0]});
  M.part=name+' diagonals';for(let i=0;i+1<nodes.length;i++){const a=nodes[i],b=nodes[i+1];M.bar(a[1]?T(a[0]):B(a[0]),b[1]?T(b[0]):B(b[0]),s.dw||s.w,s.d,K.truss)}}}

function goldenGate(D){const M=new Mesh(),own=D.decks.filter(d=>d.own&&d.paint==='highway').map(d=>d.p);
 const at=(p,u,k)=>lerpT(p.map(q=>[q[0],q[k]]),u);
 const T=640.21,road=u=>Math.abs(u)<620?81.67+2.5e-4*u-1.687e-5*u*u:(at(own[0],u,2)+at(own[1],u,2))/2;
 const c=u=>Math.abs(u)<1092?0:(at(own[0],u,1)+at(own[1],u,1))/2-(u<0?1:1.55);
 const P=(u,v,z)=>{const g=(c(u+4)-c(u-4))/8,l=Math.hypot(1,g);return[u-v*g/l,c(u)+v/l,z]};
 M.part='road slab';slab(M,P,steps(-1300,-1101,14),13.3,road,1.5,9.7);slab(M,P,steps(-1101,-981,24),15,road,1.5,9.7);slab(M,P,steps(-981,1091,30.4),13.3,road,1.5,9.7);slab(M,P,steps(1091,1400,14),13.3,road,1.5,9.7);
 for(const[t,south]of[[-T,true],[T,false]]){
  const S=[[13.3,20.4,[8,11.2,16.35],[4.8,10.4,17.4],[2.7,9.3,18.5]],[21.3,121.6,[6.92,12.07,15.3],[3.74,11.03,16.36],[1.6,10,17.42]],[122.5,161.4,[5.86,12.07,15.34],[2.65,11,16.42],[1.6,10,17.44]],[162.2,193.8,[4.79,12.07,15.36],[2.66,11.05,16.43],null],[194.6,223.7,[3.73,12.07,15.36],null,null]];
  sym(s=>{M.part='tower legs';const R=([a,b,e])=>[t-a,t+a,s*b,s*e];S.forEach((q,i)=>{for(let k=2;k<5;k++)if(q[k]){M.taper(R(q[k]),q[0],R(q[k]),q[1],{top:false});
     const nx=S[i+1];if(nx){const m=nx[k]||[q[k][0]*.6,(nx[k-1]||nx[2])[1],(nx[k-1]||nx[2])[2]];M.taper(R(q[k]),q[1],R(m),nx[0])}}});
   for(const[z0,z1,q]of[[126.5,127.9,S[2]],[166.5,168,S[3]]])for(let k=2;k<5;k++)if(q[k])M.box(t-q[k][0]-.5,t+q[k][0]+.5,s*(q[k][1]-.5),s*(q[k][2]+.5),z0,z1,{bottom:true});
   M.part='tower caps';M.box(t-4.4,t+4.4,s*11.5,s*16,223.7,225.1,{bottom:true});M.taper([t-3.2,t+3.2,s*12.6,s*14.9],225.1,[t-1.2,t+1.2,s*13,s*14.5],228.3);M.box(t-.4,t+.4,s*13.4,s*14.1,228.3,230.2)});
  M.part='tower struts and haunches';
  for(const[z0,zm,zl,w,f,a]of[[110,121.1,122.4,2.3,2.55,[5.5,8,9.5,12.1]],[149.6,160.2,161.5,2.3,2.55,[5.5,8,9.5,12.1]],[183.3,192.5,193.7,2.2,2.3,[5.5,8,9.5,12.1]],[214.4,222.7,223.7,2.2,2.3,[7.5,11,11.5,12.1]]]){
   const d=(zl-zm)/3;M.extrudeX([[-a[3],z0],[-a[3],zl],[-a[2],zl],[-a[2],zm+2*d],[-a[1],zm+2*d],[-a[1],zm+d],[-a[0],zm+d],[-a[0],zm],[a[0],zm],[a[0],zm+d],[a[1],zm+d],[a[1],zm+2*d],[a[2],zm+2*d],[a[2],zl],[a[3],zl],[a[3],z0]],t-w,t+w);M.box(t-f,t+f,-11.9,11.9,z0,z0+.9,{bottom:true});M.box(t-f,t+f,-a[0],a[0],zm-.9,zm+.02,{bottom:true})}
  const H=[[110,[[5.5,109],[7.3,106],[8.5,103],[8.8,100],[9.2,94]],10.05],[149.6,[[6,148.6],[8,147.5],[9,145],[9.3,142]],10.05],[183.3,[[10.2,181],[12,178]],12.1],[214.4,[[11.4,212],[12,207]],12.1]];
  for(const[z,p,e]of H)sym(s=>M.extrudeX([[s*(p[0][0]-.6),z+.05],...p.map(q=>[s*q[0],q[1]]),[s*e,p.at(-1)[1]],[s*e,z+.05]],t-1.6,t+1.6));
  // below the road: centres from the 1938 report's tower plate; the members' sizes are a guess
  M.part='tower bracing below the road';for(const z of[23.2,47.7,72.2])M.bar([t,-10.6,z],[t,10.6,z],3.4,2.4,K.brace);
  for(const z of[23.2,47.7])for(const s of[1,-1])M.bar([t,-13.7*s,z],[t,13.7*s,z+24.5],3,1.9,K.brace);
  M.part='tower platform';sym(s=>M.box(t-11.5,t+11.5,s*10,s*21,74,75.5,{bottom:true}));M.box(t-11.5,t+11.5,-18.5,18.5,64.9,66.2,{bottom:true});
  M.part='tower piers';const o=(a,b)=>{const k=a/9.9,j=b/20.4;const q=[[10,-16.5],[10,16.5],[7.5,18.6],[4.6,18.8],[3.8,20.7],[-3.8,20.7],[-4.6,18.8],[-7.5,18.6],[-10,16.5],[-10,-16.5],[-7.5,-18.6],[-4.6,-18.8],[-3.8,-20.7],[3.8,-20.7],[4.6,-18.8],[7.5,-18.6]];return q.map(p=>[t+p[0]*k,p[1]*j])};
  M.loft(o(10.95,21.35).map(p=>[...p,-2]),o(9.9,20.4).map(p=>[...p,13.2]));
  if(south){M.part='south fender';const F=[[0,20.6,23.5],[10,20.7,23.5],[20,19.7,22.9],[25,18.5,21.6],[30,15.7,19.5],[35,11.5,15.8],[40,4.9,10.8]],ou=[],inn=[];
   for(const[v,i,e]of F){ou.push([e,v]);inn.push([i,v])}ou.push([6.3,43],[0,45.3]);inn.push([2.5,41.4],[0,42.4]); // same number of points on both
   const full=q=>{const b=q.slice(0,-1).reverse().map(p=>[-p[0],p[1]]),r=[...q,...b],l=r.slice(1,-1).reverse().map(p=>[p[0],-p[1]]);return[...r,...l].map(p=>[p[0]+t,p[1]])};
   const O=full(ou),I=full(inn),n=O.length;for(let i=0;i<n;i++){const j=(i+1)%n,a=O[i],b=O[j],x=I[i],y=I[j];M.quad([...a,-2],[...b,-2],[...b,4.43],[...a,4.43]);M.quad([...y,-2],[...x,-2],[...x,4.43],[...y,4.43]);M.quad([...a,4.43],[...b,4.43],[...y,4.43],[...x,4.43])}
   M.box(t+19.8,t+23.3,-1,3.5,4.4,17.1);M.box(t-22,t-8,-1.5,1.5,3.6,4.4,{bottom:true})}
 }
 const top=u=>{if(Math.abs(u)<=T){const x=u/T;return 84.97+.37*x+139.91*x*x-.29*x**3+2.91*x**4}return u<0?746.95+1.0363*u+3.52e-4*u*u:744.9-1.031*u+3.488e-4*u*u};
 const RC=.462,cz=u=>top(u)-RC;
 M.part='main cables';for(const v of[13.71,-13.71]){const m=[];for(let i=-42;i<=42;i++)m.push(i===-42?-T:i===42?T:15.217*i);const s=[];for(let i=0;i<=22;i++)s.push(T+(981-T)*i/22);
  M.tube([[-1091,v,33.5],[-1042,v,49],[-992,v,65],...s.slice().reverse().map(u=>[-u,v,cz(-u)]).slice(0,-1),...m.map(u=>[u,v,cz(u)]),...s.slice(1).map(u=>[u,v,cz(u)]),[992,v,65.4],[1010,v,59.6]],RC,K.cable)}
 M.part='hanging ropes';const us=[];for(let i=-41;i<=41;i++)us.push(15.217*i-.1);for(let i=0;i<20;i++){us.push(-656.2-15.2*i);us.push(656.2+15.2*i)}us.sort((a,b)=>a-b);
 us.forEach((u,i)=>{M.ropeN=i;if(cz(u)-road(u)<2)return;for(const v of[13.71,-13.71])M.rope([u,v,road(u)-.5],[u,v,cz(u)],ROPE.gg)});
 const s={w:1.05,ht:1.15,hb:1.08,p:.5,d:.75,dw:.9,pw:.9},zt=u=>road(u)-1.03,zb=u=>road(u)-8.76;
 const main=[[-629.2,0]];for(let k=-82;k<=82;k++)main.push([7.6085*k-.1,k%2===0]);main.push([629.2,0]);truss(M,'truss',P,main,13.83,zt,zb,s);
 const sd=[[651.2,0]];for(let k=0;k<=42;k++)sd.push([656.2+7.6*k,k%2===0]);sd.push([981.5,0]);truss(M,'truss',P,sd,13.83,zt,zb,s);truss(M,'truss',P,sd.map(q=>[-q[0],q[1]]).reverse(),13.83,zt,zb,s);
 const N=i=>-1090.05+7.5*i;truss(M,'arch deck truss',P,Array.from({length:14},(_,i)=>[N(i),i%2===1]),15.65,u=>road(u)-1.35,u=>road(u)-8.95,{...s,w:.9,ht:1,hb:1});
 const lo=[10.5,24.4,32.2,37.6,41.2,43.5,44.8],up=[28.2,34.7,40,43.6,46.2,48,48.9],L=i=>lo[Math.min(i,13-i)]-.5,U=i=>up[Math.min(i,13-i)]-.5;
 M.part='Fort Point arch';for(const v of[15.65,-15.65]){for(let i=0;i<14;i++){M.bar([N(i),v,L(i)],[N(i),v,U(i)],.9,.6,(window.ARCH??K.brace));M.bar([N(i),v,U(i)],[N(i),v,road(N(i))-8.9],.9,.7,(window.ARCH??K.brace));
   if(i<13){M.bar([N(i),v,L(i)],[N(i+1),v,L(i+1)],.9,1,(window.ARCH??K.brace));M.bar([N(i),v,U(i)],[N(i+1),v,U(i+1)],.9,1,(window.ARCH??K.brace));const a=i<6.5;M.bar([N(i),v,a?U(i):L(i)],[N(i+1),v,a?L(i+1):U(i+1)],.8,.7,(window.ARCH??K.brace))}}}
 M.part='arch cross struts (guess)';for(let i=0;i<14;i++){M.bar([N(i),-15.2,L(i)],[N(i),15.2,L(i)],.7,.7,K.truss);M.bar([N(i),-15.2,U(i)],[N(i),15.2,U(i)],.7,.7,K.truss)}
 M.part='pylons';for(const[a,b,h0,h1,tp,zr,g]of[[-1101.1,-1091.2,-1098.7,-1093.6,[69.1,70.9,72.6],61.6,8],[-991.4,-981.3,-988.9,-983.8,[72.3,74.2,75.9],64.6,5]]){
  const south=a<-1050;sym(q=>{M.taper([a,b,q*(south?0:6),q*18.75],g,[a,b,q*(south?0:6),q*17.6],zr);M.box(a,b,q*14.5,q*17.4,zr,tp[0]);M.box(a+1.2,b-1.2,q*12.2,q*15.2,zr,tp[1]);M.box(h0,h1,q*13.6,q*16.2,zr,tp[2])});
  if(!south)M.box(a+.4,b-.4,-6.2,6.2,40,zr,{bottom:true})}
 sym(q=>{M.box(982,991.1,q*4,q*17.5,24,57);M.box(982,991.1,q*11.8,q*16.3,57,72.2);M.box(984,989,q*13,q*15.4,72,74.1);M.box(1081.7,1090.7,q*18.3,q*23.4,20,72.8);M.box(1083.7,1088.7,q*19.4,q*22.4,72.7,74.7)});
 M.box(982.3,990.8,-4,4,24,64.3);
 M.part='housings';M.box(-1159,-1101,-17,16.9,3,27.55);M.taper([-1200,-1159,-17,22.5],3,[-1200,-1159,-17,21.4],27.55);
 M.taper([995,1082,-19.24,19.24],24,[1011.6,1082,-19.24,19.24],64.4);M.box(1048,1082,-22.9,22.9,20,50.7);
 const va=steps(-1262,-1101.1,8.05).map((u,i)=>[u,i%2]),vb=steps(1091,1290,8.3).map((u,i)=>[u,i%2]);
 truss(M,'viaduct truss',P,va,13.5,zt,u=>road(u)-8.6,s);truss(M,'viaduct truss',P,vb,13.5,zt,u=>road(u)-8.6,s);
 M.part='viaduct bents';const bent=(q,z0,z1,cross)=>{for(const p of q)M.bar([...p,z0-3],[...p,z1],1.3,1.3,K.brace);const zs=[z0,...cross,z1];for(let k=0;k<4;k++){const a=q[k],b=q[(k+1)%4];for(const z of cross)M.bar([...a,z],[...b,z],.8,.8,K.truss);for(let i=0;i+1<zs.length;i++){if(zs[i+1]-zs[i]<2.5)continue;M.bar([...a,zs[i]],[...b,zs[i+1]],.6,.6,K.truss);M.bar([...b,zs[i]],[...a,zs[i+1]],.6,.6,K.truss)}}};
 bent([[-1147.5,8.8],[-1138.2,9.6],[-1136.7,-9.5],[-1146,-10.2]],27.6,53,[36.5,45]);bent([[-1193.9,1.5],[-1184.6,3.6],[-1180.5,-15.1],[-1189.7,-17.2]],27.6,51.8,[36.1,42.8]);
 bent([P(-1262,9.5,0),P(-1240,9.5,0),P(-1240,-9.5,0),P(-1262,-9.5,0)].map(p=>p.slice(0,2)),41,50,[]);
 bent([[1142.5,14.8],[1158.5,14.8],[1158.5,-8.7],[1142.5,-8.7]],20,59.4,[25,31.6,38,44.5,50.9,57.4]);bent([[1211.1,14.8],[1227.2,14.8],[1227.2,-8.7],[1211.1,-8.7]],14,60.8,[23.3,30.5,37.5,44.7,51.7,58.8]);bent([[1279.4,-2.3],[1274.1,20.7],[1289.7,24.3],[1295,1.3]],20,62,[27.7,34.2,40.6,47.2,53.6,60.1]);
 return M}

function bayBridge(D){const M=new Mesh(),R=D.decks.filter(d=>d.paint==='highway'&&d.rule==='measured'),tb=[];
 for(const d of R)if(d.p.some(q=>Math.abs(q[1])<8&&q[0]>-1800&&q[0]<1575))for(const q of d.p)if(q[0]>-1900&&q[0]<1600&&Math.abs(q[1])<30)tb.push([q[0],q[2]]);tb.sort((a,b)=>a[0]-b[0]);const road=u=>lerpT(tb,u),low=u=>road(u)-8.05,P=(u,v,z)=>[u,v,z];
 M.part='upper road slab';slab(M,P,steps(-1747,1575,30.8),11.1,road,1.5,8.7);M.part='lower road slab';slab(M,P,steps(-1700,1440,30.8),9.3,low,1.5,8.6);
 const s={w:.95,ht:.95,hb:.92,p:.45,d:.6};
 const TW=[-1083.7,-379.4,379.3,1083.6];
 const mk=(a,b,ph,p2)=>{const n=[],k0=Math.ceil((a-ph)/(p2/2)+.15),k1=Math.floor((b-ph)/(p2/2)-.15);n.push([a,(k0-1)&1]);for(let k=k0;k<=k1;k++)n.push([ph+k*p2/2,k&1]);n.push([b,(k1+1)&1]);return n};
 const sp=[[-1434.6,-1086.3,-1418.8,18.48],[-1081.1,-382,-1062.8,18.406],[-376.8,-27.8,-358.6,18.48],[27.8,376.7,44.35,18.48],[381.9,1081,400.3,18.402],[1086.2,1434,1104.4,18.48]];
 const PB=[[6.131e-4,-1454.1,56.21],[5.714e-4,-748.4,75.92],[6.122e-4,-35.8,81.51],[6.088e-4,34.8,81.51],[5.729e-4,748.5,75.72],[6.163e-4,1452.5,56.37]],ends=[[-1440.5,TW[0]],[TW[0],TW[1]],[TW[1],-24],[24,TW[2]],[TW[2],TW[3]],[TW[3],1448]];
 const RC=.365,ct=(i,u)=>PB[i][0]*(u-PB[i][1])**2+PB[i][2];
 let rn=0;sp.forEach((q,i)=>{const n=mk(...q);truss(M,'truss',P,n,10.05,u=>road(u)-.7,u=>road(u)-9.74,s);M.part='hanging ropes';for(const[u]of n.slice(1,-1)){M.ropeN=rn++;const z=ct(i,u)-RC;if(z-road(u)<2.5)continue;for(const v of[10.06,-10.06])M.rope([u,v,road(u)-.6],[u,v,z],ROPE.bb)}});
 M.part='main cables';for(const v of[10.06,-10.06]){const pts=i=>steps(ends[i][0],ends[i][1],16).map(u=>[u,v,ct(i,u)-RC]);
  M.tube([[-1693,v,12.8],[-1600,v,26.6],[-1520,v,39.4],[-1446,v,55],...pts(0),...pts(1).slice(1),...pts(2).slice(1)],RC,K.cable);M.tube([...pts(3),...pts(4).slice(1),...pts(5).slice(1)],RC,K.cable)}
 TW.forEach((t,i)=>{const out=i===0||i===3,zb=out?40:48,o14=out?15.2:15.78,ob=out?13.95:14.1,o130=out?12.05:12.35,plat=out?136.8:150.4,strut=out?141.55:155.15;
  const O=z=>z<zb?o14+(ob-o14)*(z-14)/(zb-14):ob+(o130-ob)*(z-zb)/(130-zb),w0=out?4.55:4.77,w1=out?3.42:3.5,w2=out?2.4:2.45,Wg=z=>z<42?w0+(w1-w0)*(z-14)/28:w1+(w2-w1)*(z-42)/88;
  sym(q=>{M.part='tower legs';const zs=[11.9,zb,strut+.45];for(let k=0;k<2;k++){const a=zs[k],b=zs[k+1];M.taper([t-1.2,t+1.2,q*(O(a)-3.7),q*O(a)],a,[t-1.2,t+1.2,q*(O(b)-3.7),q*O(b)],b,{top:k===1});
     const e=k===1?plat:b;M.taper([t-Wg(a),t+Wg(a),q*(O(a)-2.8),q*(O(a)-.75)],a,[t-Wg(e),t+Wg(e),q*(O(e)-2.8),q*(O(e)-.75)],e,{top:k===1})}
    M.part='tower tops';M.box(t-3.2,t+3.2,q*7.8,q*12.7,plat-.5,plat,{bottom:true});M.box(t-2.5,t+2.5,q*7.7,q*11.3,strut,strut+1.8,{bottom:true})});
  M.part='tower tops';M.box(t-1.6,t+1.6,-8.2,8.2,plat-.8,strut,{bottom:true});M.box(t-1.2,t+1.2,-1.2,1.2,strut,strut+2.85);M.box(t-.5,t+.5,-.9,.9,strut+2.85,strut+4.4);
  M.part='tower braces';const X=(zc,sl,dp,w,off)=>{const z=zc-off;for(const q of[1,-1]){const y1=O(z+9)-2.6,y0=O(z-9)-2.6;M.bar([t,-q*y0,z-sl*y0],[t,q*y1,z+sl*y1],w,dp,K.brace)}M.box(t-w/2+.05,t+w/2-.05,-2,2,z-1.9*sl,z+1.9*sl,{bottom:true})};
  for(const z of out?[128,107,85.1]:[141.5,120.6,98.7])X(z,1.1,1.8,2.6,2.35);for(const z of out?[28.7,46.4]:[33.8,57.3])X(z,out?.8:1.1,2.2,2.6,out?2.2:2.6);
  M.box(t-1.3,t+1.3,-O(16)+2.5,O(16)-2.5,out?14.3:15,out?18:19.3,{bottom:true});
  M.part='tower piers';const L=out?18.25:19.4,oct=(a,b,c)=>[[a,-b+c],[a,b-c],[a-c,b],[-a+c,b],[-a,b-c],[-a,-b+c],[-a+c,-b],[a-c,-b]].map(p=>[p[0]+t,p[1]]);
  M.prism(oct(7.65,L,2.5),-2,10.05);sym(q=>{M.box(t-7.6,t+7.6,q*7.4,q*(L-2.5),10,11.9);M.box(t-5.2,t+5.2,q*(L-2.6),q*L,10,11.9)});
  if(i){const ov=(a,b)=>{const r=[];for(let k=0;k<20;k++){const th=k*Math.PI/10,cs=Math.cos(th),sn=Math.sin(th);r.push([t+a*Math.sign(cs)*Math.abs(cs)**.9,b*Math.sign(sn)*Math.abs(sn)**1.15])}return r};const a=ov(15.8,28.5),b=ov(12,24);M.loft(a.map(p=>[...p,-2]),a.map(p=>[...p,5.9]),{top:false});M.loft(a.map(p=>[...p,5.9]),b.map(p=>[...p,7.4]))}});
 M.part='central anchorage';const rr=(a,b,c)=>[[a,-b+c],[a,b-c],[a-c*.3,b-c*.3],[a-c,b],[-a+c,b],[-a+c*.3,b-c*.3],[-a,b-c],[-a,-b+c],[-a+c*.3,-b+c*.3],[-a+c,-b],[a-c,-b],[a-c*.3,-b+c*.3]];
 M.prism(rr(36,21.7,6),-2,5.9,{top:false});M.loft(rr(36,21.7,6).map(p=>[...p,5.9]),rr(30.5,14.5,1).map(p=>[...p,7.45]));
 for(const[x0,y0,z0,x1,y1,z1]of[[29.8,13.55,7.4,29.5,13.45,20.85],[29.25,13.35,20.85,29.1,13.25,26.95],[28.9,13,26.95,28.8,12.95,30.65],[28.3,12.55,30.65,27.9,12.15,62.95],[27.6,12.1,62.95,27.5,12,67.75],[27.2,11.7,67.75,27.2,11.7,70.45],[27,11.4,70.45,27,11.4,72.45],[24.5,11.15,72.45,24.5,11.15,78.2]])M.taper([-x0,x0,-y0,y0],z0,[-x1,x1,-y1,y1],z1);
 sym(q=>{M.box(-24,24,q*9.1,q*11.15,78,84.5);M.box(-17,17,q*9.1,q*11.1,84.4,85.1);M.box(-8,8,q*9.1,q*11.1,85,85.7)});
 M.part='W1';M.taper([-1446.5,-1434.6,-15.65,15.65],3,[-1446.5,-1434.6,-14.9,14.9],41);M.box(-1444.4,-1436.5,-14.8,14.8,41,52.4);sym(q=>M.box(-1444.4,-1436.5,q*11.1,q*14.8,52,57.2));
 const lt=steps(-1693,-1446,9.6).map((u,i)=>[u,i%2]);truss(M,'land truss',P,lt,11.55,u=>road(u)-.7,u=>road(u)-10.95,{...s,w:1.1,hb:1.1});
 M.part='steel tower';const lx=[-1588.3,-1559];for(const y of[12,-12]){for(const x of lx)M.bar([x,y,2],[x,y,road(x)-11],1.6,1.6,K.brace);M.bar([lx[0],y,22],[lx[1],y,38],.9,1,K.brace);M.bar([lx[1],y,22],[lx[0],y,38],.9,1,K.brace);M.bar([lx[0],y,38.3],[lx[1],y,39],.9,.9,K.brace)}for(const x of lx){M.bar([x,-12,6],[x,12,22],.9,.9,K.brace);M.bar([x,12,6],[x,-12,22],.9,.9,K.brace);M.bar([x,-12,22],[x,12,22],.9,.9,K.brace)}
 M.part='San Francisco anchorage';M.taper([-1747,-1693,-14.85,14.85],3,[-1747,-1704,-13.2,13.2],36);M.box(-1747,-1704,-13.2,13.2,36,road(-1725)-1.6);sym(q=>M.box(-1747,-1722,q*11.1,q*15.4,3,48.3));
 M.part='Yerba Buena anchorage';M.taper([1432,1461,-14.9,14.9],20,[1436,1461,-14.5,14.5],42.5);M.box(1437.5,1461,-14.3,14.3,42.4,road(1450)-1.6);sym(q=>M.box(1437.5,1461,q*11.1,q*14.3,50,55.3));
 return M}

function context(D,id){const M=new Mesh();M.part='ground';const h=(i,j)=>{const v=D.g[j*D.nx+i];return v<1.05?.4:v};
 for(let j=0;j+1<D.ny;j++)for(let i=0;i+1<D.nx;i++){const q=[[i,j],[i+1,j],[i+1,j+1],[i,j+1]].map(([a,b])=>[D.x0+a*D.st,D.y0+b*D.st,h(a,b)]);if(q.every(p=>p[2]<1))continue;M.quad(...q,{col:C.land})}
 const B=40000;M.quad([-B,-B,1],[B,-B,1],[B,B,1],[-B,B,1],{col:C.water});
 M.part='other decks';for(const d of D.decks){if(id==='gg'&&d.own)continue;const p=d.p;for(let i=0;i+1<p.length;i++){const a=p[i],b=p[i+1],m=(a[0]+b[0])/2;if(id==='bb'&&(d.own||(Math.abs(a[1])<30&&m>-1850&&m<1580)))continue;
  const L=Math.hypot(b[0]-a[0],b[1]-a[1])||1,n=[-(b[1]-a[1])/L,(b[0]-a[0])/L],f=(q,w,z)=>[q[0]+n[0]*w,q[1]+n[1]*w,q[2]+z];
  M.quad(f(a,-a[4],0),f(b,-b[4],0),f(b,b[3],0),f(a,a[3],0),{col:C.road});M.quad(f(a,-a[4],-1.5),f(b,-b[4],-1.5),f(b,-b[4],0),f(a,-a[4],0),{col:C.deck,grad:0});M.quad(f(b,b[3],-1.5),f(a,a[3],-1.5),f(a,a[3],0),f(b,b[3],0),{col:C.deck,grad:0})}}
 return M}

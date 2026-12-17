import fs from 'fs';
const dir='./';
const js=f=>{const s=fs.readFileSync(dir+f,'utf8');return s.slice(s.indexOf('<script>')+8,s.indexOf('</script>'))};
const L=js('massing-learned.html'), B=js('massing-brush.html');
const core=L.slice(0,L.indexOf('// ---------- drawing')).replace('EX.map(o=>({o,','EX.filter(o=>!HIDE||!HIDE.has(o.id)).map(o=>({o,').replace(/function edgesOf\(g\)\{[\s\S]*?\n  g\.cells[^\n]*\n/,'function edgesOf(g){}\n');
const w=B.slice(B.indexOf('const brushOf'),B.indexOf('// ---------- 3. strokes'));
const M=new Function(`let HIDE=null,lot=null;${core}\n${w}\nreturn {EX,LOTS,makeGrid,tidy,refit,grow,today,wfc,height,set:(h,l)=>{HIDE=h;lot=l}}`)();
const feats=(g,h,A,n)=>{const N=g.cells.length,at=(i,j)=>{const x=g.at(i,j);return x&&x.a?h[x.j*g.nx+x.i]:0};
 let built=0,fa=0,top=0,per=0,step=0,corners=0;const lev=new Map();const band=[0,0,0,0,0],bt=[0,0,0,0,0];let back=0,backN=0;
 const dmax=Math.max(...g.cells.filter(c=>c.a).map(c=>c.ds),1);
 g.cells.forEach((c,q)=>{if(!c.a)return;const z=h[q];const b=Math.min(4,Math.floor(c.ds/7));bt[b]+=c.a;if(z)band[b]+=c.a;if(c.ds>.7*dmax){backN+=c.a;if(z)back+=c.a}
  if(z){built+=c.a;fa+=z*c.a;top=Math.max(top,z);lev.set(z,(lev.get(z)||0)+c.a);
   for(const[i,j]of[[1,0],[-1,0],[0,1],[0,-1]]){const y=at(c.i+i,c.j+j);const l=i?g.cy:g.cx;if(!y)per+=l;else if(y<z)step+=l}
   const e=at(c.i+1,c.j)>0,f=at(c.i,c.j+1)>0,d=at(c.i-1,c.j)>0,u=at(c.i,c.j-1)>0;if(!e&&!f||!f&&!d||!d&&!u||!u&&!e)corners++}});
 if(!built)return null;
 // open cells not reachable from the lot edge: closed courts
 const seen=new Set(),st=[];g.cells.forEach((c,q)=>{if(!c.a||h[q])return;if([[1,0],[-1,0],[0,1],[0,-1]].some(([i,j])=>{const x=g.at(c.i+i,c.j+j);return!x||!x.a})){seen.add(q);st.push(q)}});while(st.length){const c=g.cells[st.pop()];for(const[i,j]of[[1,0],[-1,0],[0,1],[0,-1]]){const x=g.at(c.i+i,c.j+j);if(!x||!x.a)continue;const r=x.j*g.nx+x.i;if(!h[r]&&!seen.has(r)){seen.add(r);st.push(r)}}}
 let court=0;g.cells.forEach((c,q)=>{if(c.a&&!h[q]&&!seen.has(q))court+=c.a});
 let hi=0;for(const[z,a]of lev)if(z>top/2)hi+=a;let tp=0;for(const[z,a]of lev)if(z>=top-1)tp+=a;
 return {cov:built/A,far:fa/A,top,mean:fa/built,levels:[...lev.values()].filter(a=>a>.05*built).length,compact:per/Math.sqrt(built),step:step/Math.sqrt(built),corners:corners/Math.sqrt(N),court:court/A,upper:hi/built,crown:tp/built,
  street:bt[0]?band[0]/bt[0]:0,b2:bt[1]?band[1]/bt[1]:-1,b3:bt[2]?band[2]/bt[2]:-1,rear:backN?back/backN:0,lA:Math.log(A),lN:Math.log(n)}};
// small random forest
let sd=1;const R=()=>{sd=(sd*1664525+1013904223)>>>0;return sd/4294967296};
const tree=(X,y,idx,d)=>{const p=idx.reduce((s,i)=>s+y[i],0)/idx.length;if(d===0||idx.length<12||p===0||p===1)return p;let b=null;const F=X[0].length;for(let k=0;k<5;k++){const f=Math.floor(R()*F);for(let t=0;t<8;t++){const v=X[idx[Math.floor(R()*idx.length)]][f];let a=0,as=0,c=0,cs=0;for(const i of idx)if(X[i][f]<=v){a++;as+=y[i]}else{c++;cs+=y[i]}if(a<5||c<5)continue;const g=as*(1-as/a)+cs*(1-cs/c);if(!b||g<b.g)b={g,f,v}}}if(!b)return p;return{f:b.f,v:b.v,l:tree(X,y,idx.filter(i=>X[i][b.f]<=b.v),d-1),r:tree(X,y,idx.filter(i=>X[i][b.f]>b.v),d-1)}};
const pr=(t,x)=>{while(typeof t==='object')t=x[t.f]<=t.v?t.l:t.r;return t};
const auc=(s,y)=>{const o=s.map((v,i)=>[v,y[i]]).sort((a,b)=>a[0]-b[0]);let r=0,n1=0,i=0;while(i<o.length){let j=i;while(j<o.length&&o[j][0]===o[i][0])j++;const m=(i+j+1)/2;for(let k=i;k<j;k++)if(o[k][1]){r+=m;n1++}i=j}return(r-n1*(n1+1)/2)/(n1*(o.length-n1))};
const cv=(real,fake)=>{const ks=Object.keys(real.find(Boolean));const X=[],y=[],g=[];real.forEach((r,i)=>{if(!r||!fake[i])return;X.push(ks.map(k=>r[k]));y.push(0);g.push(i%5);X.push(ks.map(k=>fake[i][k]));y.push(1);g.push(i%5)});const s=new Array(X.length);for(let f=0;f<5;f++){const tr=[...X.keys()].filter(i=>g[i]!==f);const T=[];for(let t=0;t<60;t++)T.push(tree(X,y,tr.map(()=>tr[Math.floor(R()*tr.length)]),7));[...X.keys()].filter(i=>g[i]===f).forEach(i=>s[i]=T.reduce((a,t)=>a+pr(t,X[i]),0)/60)}
 const one=ks.map((k,q)=>[k,Math.abs(auc(X.map(x=>x[q]),y)-.5)+.5]).filter(a=>!/^l[AN]$/.test(a[0])).sort((a,b)=>b[1]-a[1]).slice(0,4).map(a=>a[0]+' '+a[1].toFixed(2));return[auc(s,y),y.length/2,one]};


const all=M.EX.map(o=>{const lot={poly:o.ring,side:[1,1],cell:3};M.set(null,lot);const g=M.makeGrid(lot,o);g.cells.forEach((c,q)=>{c.ds=o.ds[q];c.dl=o.dl[q];if(o.h[q]<0)c.a=0});const A=g.cells.reduce((s,c)=>s+c.a,0);return A<60?null:feats(g,M.tidy(g,o.h.map(z=>Math.max(0,z)),1),A,o.units)}).filter(Boolean);
const r=[];for(let t=0;t<8;t++){const p=[...all].sort(()=>R()-.5),h=p.length>>1;r.push(cv(p.slice(0,h),p.slice(h,2*h))[0])}
console.log('random half of real vs other half:',r.map(x=>x.toFixed(2)).join(' '));

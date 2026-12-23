import sys,os,json,argparse,io,urllib.request
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from kit import *
OUT=ROOT+'/out'
def resolve(a,need=True):
  f=a.model or f'{ROOT}/shapes/{a.lot}.json'
  if not os.path.exists(f):
    if need or a.model: raise SystemExit(f'no model at {f} (run: tower new {a.lot})')
    return None,None,None
  T,bad,s=model(f,a.scale); print(f'model: {f}, {len(T)} triangles'+(f' (scale {a.scale:g})' if a.scale!=1 else ''))
  for x in bad: print('  FAULT',x)
  return T,bad,s
def rng(v): return ' to '.join(f'{x:.1f}' for x in v)
def new(b,a):
  f=f'{ROOT}/shapes/{b.lot}.json'
  if os.path.exists(f): raise SystemExit(f'{f} exists')
  q=shapely.minimum_rotated_rectangle(region_poly(b,min(10,b.top/2))) ; x=np.round(shapely.box(*q.bounds).bounds,1).tolist()
  s=dict(format='sfh-shape/0',lot=b.lot,bid=b.bid,name='',sources=['LiDAR'],frame=dict(crs='EPSG:7131',origin=b.origin,angle=b.angle),solids=[dict(name='tower',levels=[dict(z=0,rect=x),dict(z=round(b.top,1))])])
  open(f,'w').write(json.dumps(s,indent=1)); print(f)
def own(lot,s=None):
  """the shape's own ground outline, where the drawn footprint is wrong"""
  f=f'{ROOT}/shapes/{lot}.json'
  if s is None and os.path.exists(f): s=json.load(open(f))
  return (s or {}).get('ground_outline')
def region_poly(b,z,tol=.35): return b.G.poly(region(b,z),tol)
def profile(b,a):
  print(f'{b.lot} {b.bid[:8]}  frame angle {b.angle} deg, footprint {b.fp.area:.0f} m2, x {rng(b.fp.bounds[::2])}, y {rng(b.fp.bounds[1::2])}, top {b.top:.1f} m (99.8% of cells), {len(b.nbs)} touching neighbours')
  if b.flagged: print('  note: this building\'s LiDAR-to-footprint shift is flagged as uncertain: trust the points, not the footprint, for wall positions')
  print('   z    area   x range          y range        (region of cells whose top is above z)'); last=None
  for z in np.arange(1.5,b.top+2,a.step):
    D=region(b,z)
    if not D.any(): break
    i,j=np.nonzero(D); A=D.sum()*loft.RES**2; e=lambda v,o:(o+np.percentile(v,.5)*loft.RES,o+(np.percentile(v,99.5)+1)*loft.RES)
    X,Y=e(j,b.G.x0),e(i,b.G.y0); m='  <- step' if last and last-A>max(12,.025*b.fp.area) else ''; print(f'{z:6.1f} {A:6.0f}   {X[0]:6.1f} {X[1]:6.1f}   {Y[0]:6.1f} {Y[1]:6.1f}{m}'); last=A
  # flat roofs
  P=b.p[b.p[:,2]>12]; q=shapely.points(P[:,:2]); near=shapely.distance(q,b.reach); k=(near>1)&(near<5); k[k]&=~shapely.contains(shapely.union_all([n.buffer(1) for n in b.nbs]) if b.nbs else Polygon(),q[k]); sh=k.sum()/max(1,(near==0).sum())
  if sh>.02: print(f'  note: {100*sh:.0f}% as many points above 12 m lie 1 to 5 m outside the outline as inside it (and in no neighbour): x {rng(np.percentile(P[k,0],[2,98]))}, y {rng(np.percentile(P[k,1],[2,98]))}, z {rng(np.percentile(P[k,2],[2,98]))}. Trees and cranes, or the footprint is wrong: look at the slices')
  D=b.d[b.G.mask]; h,e=np.histogram(D[D>2],np.arange(0,b.top+20,.5)); k=np.flatnonzero(h*loft.RES**2>max(8,.012*b.fp.area)); print('  roof heights holding the most area:',', '.join(f'{e[q]+.25:.1f} m ({h[q]*loft.RES**2:.0f} m2)' for q in k))
def walls(b,a):
  """straight walls in a band of heights, along the frame's axes and at any other bearing asked for"""
  z0,z1=a.z0,a.z1; k=b.ins&b.keep&b.wall&(b.p[:,2]>=z0)&(b.p[:,2]<=z1); D=region(b,(z0+z1)/2)
  if not a.all: k&=(ndi.binary_dilation(D,iterations=5)&~ndi.binary_erosion(D,iterations=9))[b.i,b.j]
  P=b.p[k]
  print(f'{b.lot} z {z0:g} to {z1:g}: {len(P)} wall points. Lines they gather on (position, share of band\'s points, extent along the wall):')
  M=P[:,:2]@np.array([[c:=np.cos(np.radians(a.turn)),-(s:=np.sin(np.radians(a.turn)))],[s,c]])
  for n in (0,1):
    v=M[:,n]; h,e=np.histogram(v,np.arange(v.min()-1,v.max()+1,.1)); g=ndi.uniform_filter1d(h.astype(float),4)*4; o=[]
    for q in np.argsort(-g):
      if g[q]<max(25,.006*len(P)) or len(o)>13: break
      c=e[q]+.05
      if any(abs(c-x[0])<.6 for x in o): continue
      w=np.abs(v-c)<.25; u=M[w,1-n]; cnt,ed=np.histogram(u,np.arange(-120,120,1.)); r=np.flatnonzero(cnt>=2); runs=[]
      if not len(r): continue
      for y in r:
        if runs and y-runs[-1][1]<=4: runs[-1][1]=y
        else: runs.append([y,y])
      runs=[(ed[p],ed[q_+1]) for p,q_ in runs if q_-p>=2]
      if runs: o.append((float(np.median(v[w])),100*w.mean(),runs))
    for x,sh,r in sorted(o): print(f"  {'xy'[n]}{'(turned)' if a.turn else ''} = {x:6.1f}  {sh:4.1f}%  {'yx'[n]} "+', '.join(f'{p:.0f}..{q:.0f}' for p,q in r))
  g=region_poly(b,(z0+z1)/2,a.tol); print(f'LiDAR region at z {(z0+z1)/2:g}, simplified to {a.tol:g} m:')
  for q in loft.polys(g):
    if q.area<15: continue
    for n,r in enumerate([orient(q).exterior]+[i for i in q.interiors if Polygon(i).area>15]): print('  '+('hole ' if n else f'outline {q.area:.0f} m2 ')+json.dumps([[round(x,1),round(y,1)] for x,y in list(r.coords)[:-1]]))
def check(b,a):
  T,bad,s=resolve(a); warn=[]
  if s:
    fr=s.get('frame',{})
    if fr.get('origin')!=b.origin or fr.get('angle')!=b.angle: bad.append(f'frame differs from the building\'s: origin {b.origin}, angle {b.angle}')
    for nm,L in solids(s):
      if any(z1<z0 for (z0,_),(z1,_) in zip(L,L[1:])): bad.append(f'{nm}: levels must rise')
      if L[-1][0]<=L[0][0]: bad.append(f'{nm}: no height')
      for z,R in {id(R):(z,R) for z,R in L}.values():
        p=poly(R)
        if not p.is_valid: bad.append(f'{nm} z {z:g}: outline crosses itself ({shapely.is_valid_reason(p)})')
        elif p.area<1: warn.append(f'{nm} z {z:g}: outline under 1 m2 (fine for a ridge)')
        if len({area(r)>0 for r in R[1:]})>1: warn.append(f'{nm} z {z:g}: holes wound both ways')
        for r in R:
          l=np.hypot(*(np.roll(r,-1,0)-r).T)
          if (l<.3).any() and p.area>=1: warn.append(f'{nm} z {z:g}: {int((l<.3).sum())} edge(s) under 0.3 m')
    for nm,z0,p,z1,q in segments(s):
      if len(p)!=len(q) or any(len(x)!=len(y) for x,y in zip(p,q)): continue
      for x,y in zip(p,q):
        if x is y: continue
        if area(x)*area(y)<0: bad.append(f'{nm} z {z0:g}-{z1:g}: outlines wound opposite ways'); continue
        mv=[np.hypot(*(np.roll(y,-k,0)-x).T).sum() for k in range(len(x))]
        if np.argmin(mv): bad.append(f'{nm} z {z0:g}-{z1:g}: twisted, start the upper outline {int(np.argmin(mv))} corner(s) later')
  if len(T):
    V,F=np.unique(np.round(T.reshape(-1,3),4),axis=0,return_inverse=True)
    M=mani(V,F.reshape(-1,3)); 
    print(f'closed solid: {"yes" if M.status()==m3.Error.NoError else "NO, "+str(M.status())}; volume {M.volume():.0f} m3; z {rng((T[:,:,2].min(),T[:,:,2].max()))} m; {len(M.decompose())} separate piece(s)')
    if T[:,:,2].min()>.01: warn.append(f'nothing touches the ground (lowest z {T[:,:,2].min():.1f})')
    v=T.reshape(-1,3); v=np.unique(np.round(v,2),axis=0); d=shapely.distance(shapely.points(v[:,:2]),b.fp); k=d>.5
    if k.any(): i=int(d.argmax()); warn.append(f'{int(k.sum())} corner(s) more than 0.5 m outside the drawn footprint, worst {d[i]:.1f} m at x {v[i,0]:.1f} y {v[i,1]:.1f} z {v[i,2]:.1f} (reported, not forbidden)')
  for x in warn: print('  note ',x)
  for x in bad: print('  FAULT',x)
  print('check:',f'{len(bad)} fault(s)' if bad else 'ok'); return T,bad
def table(b,r,T):
  L=[('today',b.today),('automatic',b.auto)]+([('model',T)] if T is not None and len(T) else []); O={}
  print(f'{b.lot}: {len(r.W)} wall and {len(r.F)} roof points held out; mean plan area {r.area.mean():.0f} m2'); print('             area err   wall mean/median  <1 m    roof mean/median  <1 m   surface >1.5 m from points   outside   triangles')
  for n,t in L:
    m=O[n]=measure(b,r,t); print(f"  {n:10s} {m['area']:6.1f}%   {m['wall']:5.2f} / {m['wallm']:.2f} m  {m['w1']:4.0f}%   {m['roof']:5.2f} / {m['roofm']:.2f} m  {m['r1']:4.0f}%   {m['far']:12.0f}%  {m['out']:17.0f} m2  {TRI[b.lot] if n=='today' else m['tri']:8d}")
  return O
def score(b,a):
  T,bad,s=resolve(a,False); g=own(b.lot,s)
  if g:
    b0=load(b.lot); print('\nInside the drawn footprint only:'); table(b0,Ref(b0),T); b=load(b.lot,g); print('\nInside the shape\'s ground_outline as well (everything below uses this):')
  r=Ref(b); O=table(b,r,T)
  if T is None: print('no model yet'); return O
  if not len(T): return O
  m=O['model']
  print('\nPlan area by height, m2 (LiDAR, model, difference; error = cells that disagree, % of mean plan area)')
  n=max(1,round(len(r.zs)/12)); 
  for k in range(0,len(r.zs),n):
    s=slice(k,k+n); print(f"  z {r.zs[s][0]-1.5:5.0f} to {r.zs[s][-1]+1.5:3.0f}:  {r.area[s].mean():6.0f} {m['prof'][s].mean():6.0f} {m['prof'][s].mean()-r.area[s].mean():+6.0f}   err {100*m['sd'][s].mean()/r.area.mean():4.1f}%")
  # wall offsets by side and height
  top=T[:,:,2].max(); B=np.unique(np.r_[4.5,np.linspace(4.5,max(top,6),7)[1:]]); off={(i,j):[] for i in range(6) for j in range(4)}
  for z in r.zs:
    if z>=top: break
    s=segs(T,z); s=s[np.hypot(*(s[:,1]-s[:,0]).T)>.05]
    if not len(s): continue
    Lz=shapely.linestrings(s); k=np.flatnonzero(r.near&(np.abs(b.p[:,2]-z)<1)); k=k[::max(1,len(k)//4000)]
    if not len(k): continue
    q=shapely.points(b.p[k,:2]); i,d=shapely.STRtree(Lz).query_nearest(q,all_matches=False,return_distance=True); e=s[i[1]]; t=e[:,1]-e[:,0]; t/=np.hypot(*t.T)[:,None]; nn=np.column_stack([t[:,1],-t[:,0]]); sg=((b.p[k,:2]-e[:,0])*nn).sum(1); d=d*np.sign(sg); sd=np.where(np.abs(nn[:,0])>=np.abs(nn[:,1]),np.where(nn[:,0]>0,0,1),np.where(nn[:,1]>0,2,3)); bi=min(5,int(np.searchsorted(B,z,'right')-1))
    for j in range(4): off[bi,j].append(d[(sd==j)&(np.abs(d)<3)])
  print('\nWalls: median offset of the points from the model by side, m (+ = points outside, model too small there; - = model too big; . = few points)'); print('  z range      '+''.join(f'{x:>8s}' for x in SIDES))
  for i in range(5,-1,-1):
    v=[np.concatenate(off[i,j]) if off[i,j] else np.zeros(0) for j in range(4)]; print(f'  {B[i]:4.0f} to {B[i+1]:4.0f} '+''.join(f'{np.median(x):+8.2f}' if len(x)>40 else '       .' for x in v))
  # patches where the tops disagree
  H=hmap(b,T); D=np.where(b.G.mask,b.d,0); D=np.where(D<2.5,0,D); E=[]
  for sgn,kind in ((1,'MISSING'),(-1,'EXTRA')):
    k=loft.opn(sgn*(D-H)>1,1.); l,c=ndi.label(k)
    for q in range(1,c+1):
      i,j=np.nonzero(l==q); A=len(i)*loft.RES**2
      if A<4: continue
      dd,hh=D[i,j],H[i,j]; vol=np.abs(dd-hh).sum()*loft.RES**2; x=b.G.x0+np.percentile(j,[2,98])*loft.RES; y=b.G.y0+np.percentile(i,[2,98])*loft.RES; cx,cy=x.mean()-(b.fp.bounds[0]+b.fp.bounds[2])/2,y.mean()-(b.fp.bounds[1]+b.fp.bounds[3])/2; E.append((vol,f"{kind} {A:5.0f} m2, {vol:6.0f} m3: LiDAR top {np.median(dd):6.1f}, model top {np.median(hh):6.1f};  x {x[0]:6.1f} to {x[1]:6.1f}, y {y[0]:6.1f} to {y[1]:6.1f}  (side {('+x' if cx>0 else '-x') if abs(cx)>abs(cy) else ('+y' if cy>0 else '-y')})"))
  E.sort(key=lambda x:-x[0]); tot=r.area.mean()*(r.zs[-1]+1.5); print(f'\nBiggest patches where the tops disagree by over 1 m (100 m3 = {10000/tot:.2f}% of the area error)')
  for v,s in E[:10]: print('  '+s)
  if not E: print('  none')
  return O
def look(b,a):
  import draw
  T,_,_=resolve(a,False); T=T if T is not None and len(T) else None; tag=f'{OUT}/{b.lot}'
  zs=a.z or [round(z,1) for z in np.linspace(max(3,b.top*.03),b.top*.97,6)]
  if a.what in('slices','all'): draw.slices(b,T,zs,tag+'_slices.png',a.half)
  if a.what in('sides','all'): draw.elevation(b,T,tag+'_sides.png')
  if a.what in('roof','all'): draw.roof(b,T,tag+'_roof.png',a.above)
  if a.what in('3d','all'): draw.sheet(b,T,tag+'_3d.png',{'today':f'{TRI[b.lot]} tri','automatic':f'{len(b.auto)} tri','model':f'{len(T)} tri' if T is not None else ''})
def photo(b,a):
  import draw; plt=draw.plt; from PIL import Image; from pyproj import Transformer
  F=Transformer.from_crs('EPSG:7131','EPSG:3857',always_xy=True); W=20037508.342789244; Z=19; n=512; side=2*W/2**Z; q=b.fp.bounds; m=a.margin; r=.1
  for yr in a.year:
    lay=yr if '_' in yr else f'p{yr}_rgb8cm'; X,Y=np.meshgrid(np.arange(q[0]-m,q[2]+m,r),np.arange(q[3]+m,q[1]-m,-r)); c,s=np.cos(np.radians(b.angle)),np.sin(np.radians(b.angle)); gx,gy=F.transform(b.origin[0]+b.shift[0]+c*X-s*Y,b.origin[1]+b.shift[1]+s*X+c*Y)
    u=(gx+W)/side*n; v=(W-gy)/side*n; tx,ty=(u//n).astype(int),(v//n).astype(int); I=np.full((*X.shape,3),255,np.uint8)
    for x,y in sorted(set(zip(tx.ravel().tolist(),ty.ravel().tolist()))):
      f=f'{ROOT}/tiles/{lay}_{x}_{y}.png'
      if not os.path.exists(f):
        with urllib.request.urlopen(urllib.request.Request(f'https://tile.sf.gov/api/tiles/{lay}/{Z}/{x}/{y}',headers={'User-Agent':'Mozilla/5.0 (compatible; tile-fetch)'}),timeout=60) as h: d=h.read()
        if not d: continue
        open(f,'wb').write(d)
      t=np.asarray(Image.open(f).convert('RGB')); k=(tx==x)&(ty==y); sc=t.shape[0]/n; I[k]=t[((v[k]-y*n)*sc).astype(int),((u[k]-x*n)*sc).astype(int)]
    w=q[2]-q[0]+2*m; h=q[3]-q[1]+2*m; k=11/max(w,h); fg,ax=plt.subplots(figsize=(w*k+.6,h*k+.7),layout='constrained'); ax.imshow(I,extent=(q[0]-m,q[2]+m,q[1]-m,q[3]+m)); draw.outl(ax,b.fp,c='#39ff14',lw=1.6)
    draw.grid(ax,10,10); ax.set_axisbelow(False); ax.grid(lw=.4,c='w',alpha=.35); ax.set_title(f'{b.lot}: City and County of San Francisco aerial, {lay}. Green: drawn footprint at ground.\nTall roofs lean away from it in the photo; judge form here, not position.',fontsize=9); draw.north(b,ax); fn=f'{OUT}/{b.lot}_photo_{yr}.png'; fg.savefig(fn,dpi=100); plt.close(fg); print(fn)
P=argparse.ArgumentParser(prog='tower'); S=P.add_subparsers(dest='cmd',required=True)
def cmd(n,f,h,mod=True):
  p=S.add_parser(n,help=h); p.add_argument('lot'); p.set_defaults(f=f)
  if mod: p.add_argument('--model',help='a .json shape or an .stl (default shapes/<lot>.json)'); p.add_argument('--scale',type=float,default=1.,help='multiply an STL by this to get metres')
  return p
cmd('new',new,'write a starter shape',False)
cmd('profile',profile,'plan area and extents by height, roof heights',False).add_argument('--step',type=float,default=6)
p=cmd('walls',walls,'where the straight walls are between two heights, and the outline there',False); p.add_argument('z0',type=float); p.add_argument('z1',type=float); p.add_argument('--turn',type=float,default=0,help='look along axes turned by this many degrees'); p.add_argument('--tol',type=float,default=.5); p.add_argument('--all',action='store_true',help='count points well inside the outline too')
cmd('check',check,'validate'); cmd('score',score,'score against LiDAR, today and automatic')
p=cmd('look',look,'write PNGs'); p.add_argument('what',nargs='?',default='all',choices=['all','slices','sides','roof','3d']); p.add_argument('--z',type=float,nargs='+'); p.add_argument('--above',type=float,help='roof: colour only heights above this'); p.add_argument('--half',type=float,default=1.)
p=cmd('photo',photo,'top-down aerial',False); p.add_argument('--year',nargs='+',default=['2023']); p.add_argument('--margin',type=float,default=12)
a=P.parse_args()
if a.cmd in('score','new','check'): b=load(a.lot)
else: m=getattr(a,'model',None); b=load(a.lot,own(a.lot,json.load(open(m)) if m and m.endswith('.json') else None))
a.f(b,a)

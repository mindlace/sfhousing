import numpy as np, shapely, cv2
from scipy import ndimage as ndi
from skimage.measure import find_contours
from shapely.geometry import Polygon, MultiPolygon
from shapely.ops import unary_union
RES=.25; DZ=3.0
def disk(r): 
  k=int(round(r/RES)); y,x=np.ogrid[-k:k+1,-k:k+1]; return (x*x+y*y<=k*k+.5).astype(np.uint8)
def mo(m,op,r): return cv2.morphologyEx(m.astype(np.uint8),op,disk(r),borderType=cv2.BORDER_CONSTANT,borderValue=0).astype(bool)
opn=lambda m,r: mo(m,cv2.MORPH_OPEN,r); cls=lambda m,r: mo(m,cv2.MORPH_CLOSE,r)
def polys(g): return [q for q in shapely.get_parts(shapely.make_valid(g)) if q.geom_type=='Polygon'] if not g.is_empty else []
class Grid:
  def __init__(s,fp,nbs):
    b=fp.bounds; s.x0,s.y0=b[0]-4,b[1]-4; s.nx=int((b[2]-b[0]+8)/RES)+1; s.ny=int((b[3]-b[1]+8)/RES)+1
    X,Y=np.meshgrid(s.x0+(np.arange(s.nx)+.5)*RES,s.y0+(np.arange(s.ny)+.5)*RES); s.X,s.Y=X,Y
    al=fp.buffer(1.0)
    o=unary_union([n.difference(fp) for n in nbs]) if nbs else None
    if o is not None: al=al.difference(o)
    s.allowed=al; s.mask=shapely.contains_xy(al,X,Y)
  def ij(s,x,y): return np.clip(((y-s.y0)/RES).astype(int),0,s.ny-1),np.clip(((x-s.x0)/RES).astype(int),0,s.nx-1)
  def dsm(s,p,g):
    d=np.full(s.ny*s.nx,-np.inf); i,j=s.ij(p[:,0],p[:,1]); np.maximum.at(d,i*s.nx+j,p[:,2]-g); d=d.reshape(s.ny,s.nx)
    bad=~np.isfinite(d)
    if bad.any():
      dist,(a,b)=ndi.distance_transform_edt(bad,return_indices=True); f=d[a,b]; d=np.where(bad&(dist<=4),f,np.where(bad,-1,d))
    return d
  def poly(s,m,tol):
    out=[]
    mm=np.pad(m.astype(float),1)
    rings=[np.column_stack([s.x0+(c[:,1]-.5)*RES,s.y0+(c[:,0]-.5)*RES]) for c in find_contours(mm,.5) if len(c)>8]
    ps=sorted([Polygon(r) for r in rings],key=lambda q:-q.area); 
    outer=[]
    for q in ps:
      q=shapely.make_valid(q)
      for k,o in enumerate(outer):
        if o.contains(q.representative_point()): outer[k]=o.difference(q); break
      else: outer.append(q)
    g=unary_union(outer).simplify(tol)
    return g
def comps(m,amin):
  l,n=ndi.label(m); 
  if not n: return []
  a=np.bincount(l.ravel())[1:]*RES*RES
  return [l==k+1 for k in range(n) if a[k]>=amin]
def regions(G,dsm,p,g,zs,src,amin):
  """per level mask. src R: cells whose top reaches the level's middle. P: the slice's own points, closed and filled."""
  z=p[:,2]-g; pi,pj=G.ij(p[:,0],p[:,1]); out=[]; fell=[]
  for zm in zs:
    D=(dsm>=zm)&G.mask; D=opn(cls(D,.75)&G.mask,1.0)
    fb=False
    if src=='P':
      k=(z>=zm-DZ/2)&(z<zm+DZ/2); W=np.zeros(D.shape,int); np.add.at(W,(pi[k],pj[k]),1)
      W=(W>=1)&(dsm>=zm)&G.mask
      F=ndi.binary_fill_holes(cls(W,1.5))&G.mask
      H=comps(opn(F&(dsm<zm-1),1.0),20)
      for h in H: F&=~h
      F=opn(F,1.0)
      # a slice whose ring does not close cannot be filled: take the raster's region
      a,b=F.sum(),D.sum()
      if b and a<.85*b: F=D; fb=True
      D=F
    out.append(D); fell.append(fb)
  return out,fell
class Chain: pass
def build(G,dsm,p,g,src,slopes=True,amin=20,tol=.45,ztop=None):
  z=p[:,2]-g; pi,pj=G.ij(p[:,0],p[:,1])
  hh=dsm[G.mask]; hh=hh[hh>2.5]
  if len(hh)<100: return [],{}
  p99=np.percentile(hh,99.5)
  zs=np.arange(3.0+DZ/2,p99+.01,DZ)
  if not len(zs): zs=np.array([p99/2])
  R,fell=regions(G,dsm,p,g,zs,'R',amin)
  # region tree
  nodes=[];prev=[]
  for i,m in enumerate(R):
    cur=[]
    for c in comps(m,amin):
      n=Chain(); n.i=i; n.m=c; n.a=c.sum()*RES*RES; n.kids=[]; n.par=None
      if i:
        v=[(c&q.m).sum() for q in prev]
        if not v or max(v)==0: continue
        n.par=prev[int(np.argmax(v))]; n.par.kids.append(n)
      cur.append(n); nodes.append(n)
    prev=cur
  # chains
  def ledge(a,b):
    ring=opn(a.m&~cls(b.m,.5),.75); A=ring.sum()*RES*RES
    if A<max(10,.01*a.a): return None
    h=dsm[ring]; q=np.percentile(h,[25,50,75])
    return q[1]
  chains=[]
  def start(n,parent,zb):
    c=Chain(); c.par=parent; c.zb=zb; c.ns=[n]; c.kids=[]; chains.append(c)
    if parent: parent.kids.append(c)
    while True:
      t=c.ns[-1]; K=t.kids
      if len(K)==0:
        c.zt=float(np.median(dsm[t.m])); c.zt=max(c.zt,zs[t.i]) ; return
      if len(K)==1:
        l=ledge(t,K[0])
        if l is None: c.ns.append(K[0]); continue
        c.zt=float(l); start(K[0],c,c.zt); return
      ring=t.m.copy()
      for k in K: ring&=~k.m
      h=dsm[opn(ring,.5)]; h=h if h.size else np.array([zs[t.i]+DZ/2])
      c.zt=float(np.median(h))
      for k in K: start(k,c,c.zt)
      return
  for n in [n for n in nodes if n.par is None and n.i==0]: start(n,None,0.0)
  out=[]
  for c in chains: out+=fit(G,dsm,p,z,zs,c.ns,c.zb,c.zt,slopes,src,tol)
  return out,dict(fell=np.mean(fell),nlev=len(zs))
def measure(P,ms,lev,G,src,p,z,zs):
  """offsets [level, edge] of the region's edge from the template's edges, along each outward normal"""
  E=[]
  for r in [P.exterior]+list(P.interiors):
    c=np.array(shapely.geometry.polygon.orient(Polygon(r),1).exterior.coords)[:-1]
    E.append(c)
  A=np.concatenate(E); B=np.concatenate([np.roll(c,-1,0) for c in E]); hole=np.concatenate([np.full(len(c),k>0) for k,c in enumerate(E)])
  d=B-A; L=np.hypot(*d.T); t=d/L[:,None]; n=np.column_stack([t[:,1],-t[:,0]])*np.where(hole,-1,1)[:,None]
  O=np.full((len(ms),len(A)),np.nan); s=np.arange(-4,2.51,.125)
  for k in range(len(A)):
    m=max(1,int(L[k]/.5)); u=(np.arange(m)+.5)/m
    q=A[k]+u[:,None]*d[k]
    S=q[:,None,:]+s[None,:,None]*n[k]
    i,j=G.ij(S[...,0],S[...,1])
    for w,M in enumerate(ms):
      I=M[i,j]; ch=I[:,:-1]&~I[:,1:]; pos=(s[:-1]+s[1:])/2
      dd=np.where(ch,np.abs(pos),99); b=dd.argmin(1); ok=dd[np.arange(m),b]<99
      if ok.sum()>=max(1,.4*m): O[w,k]=np.median(pos[b[ok]])
  if src=='P':
    for w,l in enumerate(lev):
      q=p[(z>=zs[l]-DZ/2)&(z<zs[l]+DZ/2),:2]
      for k in np.flatnonzero((L>=2)&np.isfinite(O[w])):
        v=q-A[k]; a=v@t[k]; e=v@n[k]; g_=(a>.3)&(a<L[k]-.3)&(np.abs(e-O[w,k])<.45)
        if g_.sum()>=6: O[w,k]=np.median(e[g_])
  return E,A,L,n,O
def displace(E,L,n,o):
  """vertex moves whose edges take the offsets o, least squares, lightly smoothed"""
  N=len(L); out=[];b=0
  for c in E:
    m=len(c); M=np.zeros((m*2+2*m,2*m)); y=np.zeros(m*4)
    for k in range(m):
      w=np.sqrt(L[b+k]); a,q=k,(k+1)%m
      for r,v in ((2*k,a),(2*k+1,q)): M[r,2*v:2*v+2]=n[b+k]*w; y[r]=o[b+k]*w
      for x in (0,1): M[2*m+2*k+x,2*a+x]=.12; M[2*m+2*k+x,2*q+x]=-.12
    out.append(c+np.linalg.lstsq(M,y,rcond=None)[0].reshape(m,2)); b+=m
  return out
def topoly(E): 
  q=Polygon(E[0],[h for h in E[1:]]); return q
def symd(P,m,G):
  I=shapely.contains_xy(P,G.X,G.Y) if P.is_valid else np.zeros(m.shape,bool); return (I^m).sum()/max(1,m.sum())
def fit(G,dsm,p,z,zs,ns,zb,zt,slopes,src,tol,depth=0):
  ms=[n.m for n in ns]; lev=[n.i for n in ns]
  st=np.mean(ms,0)>=.5
  g=[q for q in polys(G.poly(st,tol)) if q.area>8]
  if not g: return []
  P=max(g,key=lambda q:q.area); P=Polygon(P.exterior,[h for h in P.interiors if Polygon(h).area>20]); P=shapely.make_valid(P.buffer(0))
  if P.geom_type!='Polygon': P=max(polys(P),key=lambda q:q.area)
  E,A,L,n,O=measure(P,ms,lev,G,src,p,z,zs)
  N=len(ms); K=[0,N-1] if N>1 else [0]
  # fill gaps along the height
  for k in range(O.shape[1]):
    f=np.isfinite(O[:,k])
    O[:,k]=np.interp(np.arange(N),np.flatnonzero(f),O[f,k]) if f.any() else 0
  W=L/L.sum(); med=np.median(O,0)
  # clean outline: move every edge to its own median
  def pwl(K):
    if len(K)==1: return med[None,:],np.repeat(med[None,:],N,0)
    B=np.zeros((N,len(K)))
    for q in range(len(K)): 
      e=np.zeros(len(K)); e[q]=1; B[:,q]=np.interp(np.arange(N),K,e)
    C=np.linalg.lstsq(B,O,rcond=None)[0]
    for _ in range(4):
      r=np.abs(O-B@C); w=1/np.maximum(r,.15)
      for k in range(O.shape[1]):
        if L[k]>1: C[:,k]=np.linalg.lstsq(B*np.sqrt(w[:,k:k+1]),O[:,k]*np.sqrt(w[:,k]),rcond=None)[0]
    return C,B@C
  C=med[None,:]; F=np.repeat(C,N,0); mode='flat'; kn=[0]
  err=lambda F:(np.abs(O-F)*W).sum(1)
  if slopes and N>=4:
    C1,F1=pwl([0,N-1]); K=[0,N-1]
    while len(K)<6:
      e=ndi.uniform_filter1d(err(F1),3) if N>5 else err(F1); e=e.copy()
      for q in K: e[max(0,q-2):q+3]=0
      w=int(e.argmax())
      if e[w]<.25: break
      K2=sorted(K+[w]); C2,F2=pwl(K2)
      if err(F2).mean()>.8*err(F1).mean(): break
      K,C1,F1=K2,C2,F2
    # a slope must move the outline, and explain it better than an upright wall
    move=((C1.max(0)-C1.min(0))*W).sum()
    if move>.3 and err(F1).mean()<.75*err(F).mean():
      C0=C
      still=(C1.max(0)-C1.min(0))<.25; C1=np.where(still[None,:],med[None,:],C1); C,mode,kn=C1,'slope',K
  Ek=[displace(E,L,n,o) for o in C]; Pk=[topoly(e) for e in Ek]
  if any((not q.is_valid) or q.area<5 for q in Pk):
    mode,kn='flat',[0]; Ek=[displace(E,L,n,med)]; Pk=[topoly(Ek[0])]
    if not Pk[0].is_valid: Ek=[E]; Pk=[P]
  c=Chain(); c.E=Ek; c.P=Pk; c.mode=mode; c.zb=zb; c.zt=max(zt,zb+.3)
  if mode=='slope':
    zk=[zs[lev[k]] for k in kn]; zk[0]=zb; zk[-1]=c.zt
    c.zk=zk
    if any(b-a<.2 for a,b in zip(zk,zk[1:])): c.mode='flat'; c.E=[Ek[0]]; c.P=[Pk[0]]
  if c.mode=='flat': c.E=[c.E[0],c.E[0]]; c.P=[c.P[0]]*2; c.zk=[c.zb,c.zt]
  if c.mode=='slope':
    d=Chain(); d.mode='flat'; d.zb,d.zt=c.zb,c.zt; d.zk=[c.zb,c.zt]; q=displace(E,L,n,med); d.E=[q,q]; d.P=[topoly(q)]*2
    if d.P[0].is_valid and np.mean([symd(section(c,zs[l]),m,G)-symd(d.P[0],m,G) for l,m in zip(lev,ms)])>-.003: mode='flat'; c.mode,c.zk,c.E,c.P=d.mode,d.zk,d.E,d.P
  c.move=float(((C.max(0)-C.min(0))*W).sum()) if mode=='slope' else 0.
  c.rng=float((np.abs(np.percentile(O,95,0)-np.percentile(O,5,0))*W).sum())
  # outline changes shape inside the chain: split where it changes most
  if N>=4 and depth<5:
    s=np.array([symd(section(c,zs[l]),m,G) for l,m in zip(lev,ms)])
    s2=ndi.uniform_filter1d(s,3)
    if s2.max()>.05:
      S=np.array([m.ravel()[::7] for m in ms]).astype(float); best=None
      for q in range(2,N-1):
        a,b=S[:q].mean(0),S[q:].mean(0); v=np.minimum(a,1-a).sum()*q+np.minimum(b,1-b).sum()*(N-q)
        if best is None or v<best[0]: best=(v,q)
      q=best[1]; zz=(zs[lev[q-1]]+zs[lev[q]])/2
      lo=fit(G,dsm,p,z,zs,ns[:q],zb,zz,slopes,src,tol,depth+1); hi=fit(G,dsm,p,z,zs,ns[q:],zz,zt,slopes,src,tol,depth+1)
      f=lambda cs:np.mean([symd(section_all(cs,zs[l]),m,G) for l,m in zip(lev,ms)])
      if lo and hi and f(lo+hi)<.7*s.mean(): return lo+hi
  return [c]
def section(c,z):
  if z<c.zb or z>=c.zt: return Polygon()
  k=min(np.searchsorted(c.zk,z,side='right')-1,len(c.zk)-2); a=(z-c.zk[k])/(c.zk[k+1]-c.zk[k])
  if c.mode=='flat': return c.P[0]
  q=topoly([(1-a)*x+a*y for x,y in zip(c.E[k],c.E[k+1])]); return q if q.is_valid else q.buffer(0)
def section_all(cs,z): 
  g=[section(c,z) for c in cs]; g=[q for q in g if not q.is_empty]
  return unary_union(g) if g else Polygon()
def tris(cs):
  import mapbox_earcut as ec
  T=[]
  for c in cs:
    for k in range(len(c.zk)-1):
      for x,y in zip(c.E[k],c.E[k+1]):
        a=np.column_stack([x,np.full(len(x),c.zk[k])]); b=np.column_stack([y,np.full(len(y),c.zk[k+1])]); a2,b2=np.roll(a,-1,0),np.roll(b,-1,0)
        T+= [np.stack([a,a2,b2],1),np.stack([a,b2,b],1)]
    g=c.P[-1]
    up=[d.P[0] for d in cs if d is not c and abs(d.zb-c.zt)<.01]
    if up: g=g.difference(unary_union(up))
    for q in polys(g): T.append(capt(q,c.zt))
  return np.concatenate(T) if T else np.zeros((0,3,3))
def capt(q,z):
  import mapbox_earcut as ec
  rs=[np.array(r.coords)[:-1] for r in [q.exterior]+list(q.interiors)]; v=np.concatenate(rs); e=np.cumsum([len(r) for r in rs]).astype(np.uint32)
  i=ec.triangulate_float64(v,e).reshape(-1,3); return np.concatenate([v[i],np.full((*i.shape,1),z)],2)

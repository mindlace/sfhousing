"""Shape format, meshing and the shared measures. Everything is in the building's local frame (see README.md)."""
import os,json,numpy as np,shapely
from shapely.geometry import Polygon,MultiPolygon
from shapely.geometry.polygon import orient
import mapbox_earcut as ec, manifold3d as m3
from scipy import ndimage as ndi
from scipy.spatial import cKDTree
import loft
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__))); STEP=3.
TRI={'0259026':2358,'3719450':3136,'3722080':2292,'3725129':4934,'3748033':894,'3736A001':1196,'0240003':488,'0234017':8954}
SIDES=('+x','-x','+y','-y')
class Bld: pass
def load(lot,own=None):
  f=f'{ROOT}/data/{lot}.npz'
  if not os.path.exists(f): raise SystemExit(f'no building {lot}; have: '+' '.join(sorted(x[:-4] for x in os.listdir(ROOT+'/data'))))
  z=np.load(f); b=Bld(); b.__dict__.update(json.loads(str(z['meta']))); b.p=z['p'].astype(float); b.hold=z['hold']; b.today=z['today']; b.auto=z['auto']
  b.fp=shapely.make_valid(shapely.from_wkt(b.fp)); b.nbs=[shapely.make_valid(shapely.from_wkt(n)) for n in b.nbs]
  b.own=Polygon(own) if own else None; b.reach=b.fp if b.own is None else shapely.union(b.fp,b.own).buffer(.01).buffer(-.01)
  b.G=loft.Grid(b.reach,b.nbs); b.i,b.j=b.G.ij(b.p[:,0],b.p[:,1]); g=b.G
  b.inb=(b.p[:,0]>g.x0)&(b.p[:,1]>g.y0)&(b.p[:,0]<g.x0+g.nx*loft.RES)&(b.p[:,1]<g.y0+g.ny*loft.RES)
  b.ins=g.mask[b.i,b.j]&b.inb; q=b.p[b.inb]*[1,1,.33]; b.keep=np.zeros(len(b.p),bool); b.keep[b.inb]=cKDTree(q).query_ball_point(q,.7,workers=4,return_length=True)>=14  # strays: glass echoes, birds, rails
  b.d=g.dsm(b.p[b.keep],0.); b.loc=ndi.maximum_filter(b.d,7); b.wall=b.loc[b.i,b.j]-b.p[:,2]>1
  b.top=float(np.percentile(b.d[g.mask],99.8)); return b
def region(b,z):
  """cells of the building whose top reaches z (thin gaps closed, thin spikes dropped)"""
  D=(b.d>=z)&b.G.mask; return loft.opn(loft.cls(D,.75)&b.G.mask,1.0)

# ---- the shape format
def rect(r): x0,y0,x1,y1=r; return [[x0,y0],[x1,y0],[x1,y1],[x0,y1]]
def rings(l,prev):
  if 'rect' in l: o=[rect(l['rect'])]
  elif 'outline' in l: o=[l['outline']]
  elif prev is None: raise ValueError('the first level needs an outline or a rect')
  else: return prev
  return [np.array(r,float) for r in o+l.get('holes',[])]
def solids(shape):
  """[(name, [(z, [ring, ...]), ...])] with outlines counter-clockwise and holes clockwise"""
  out=[]
  for n,s in enumerate(shape.get('solids',[])):
    nm=s.get('name',f'solid {n+1}'); prev=None; L=[]
    if 'box' in s:
      x0,y0,z0,x1,y1,z1=s['box']; r=[np.array(rect([x0,y0,x1,y1]),float)]; out.append((nm,[(z0,r),(z1,r)])); continue
    for l in s['levels']:
      prev=rings(l,prev); L.append((float(l['z']),prev))
    out.append((nm,L))
  return out
area=lambda r:.5*float(np.sum(r[:,0]*np.roll(r[:,1],-1)-np.roll(r[:,0],-1)*r[:,1]))
cross2=lambda a,b:a[:,0]*b[:,1]-a[:,1]*b[:,0]
def poly(R): return Polygon(R[0],R[1:])
def cap(R):
  e=np.cumsum([len(r) for r in R]).astype(np.uint32); return ec.triangulate_float64(np.concatenate(R),e).reshape(-1,3).astype(int)
def segments(shape):
  """each pair of levels at different heights: (name, z0, rings0, z1, rings1)"""
  for nm,L in solids(shape):
    for (z0,a),(z1,b) in zip(L,L[1:]):
      if z1>z0: yield nm,z0,a,z1,b
def turn(R,flip): return [r[::-1] if f else r for r,f in zip(R,flip)]
def prism(z0,a,z1,b):
  flip=[(area(r)<0)==(k==0) for k,r in enumerate(a)]; a,b=turn(a,flip),turn(b,flip); n=sum(map(len,a))
  V=np.concatenate([np.column_stack([np.concatenate(R),np.full(n,z)]) for R,z in ((a,z0),(b,z1))]); F=[]
  lo=cap(a); hi=cap(b)
  for C in (lo,hi):
    q=(b if C is hi else a); v=np.concatenate(q)[C]; s=cross2(v[:,1]-v[:,0],v[:,2]-v[:,0])<0
    C[s]=C[s][:,::-1]
  F+=[lo[:,::-1],hi+n]; k=0
  for r in a:
    m=len(r); i=np.arange(m)+k; j=(np.arange(m)+1)%m+k; F+=[np.column_stack([i,j,j+n]),np.column_stack([i,j+n,i+n])]; k+=m
  return V,np.concatenate(F)
def mani(V,F):
  me=m3.Mesh64(np.ascontiguousarray(V,float),np.ascontiguousarray(F,np.uint64)); me.merge(); return m3.Manifold(me)
def soup(M): me=M.to_mesh64(); return np.asarray(me.vert_properties)[:,:3][np.asarray(me.tri_verts).astype(int)]
def build(shape):
  """the union of the solids: (triangles, faults)"""
  P=[];bad=[]
  for nm,z0,a,z1,b in segments(shape):
    if len(a)!=len(b) or any(len(x)!=len(y) for x,y in zip(a,b)): bad.append(f'{nm} z {z0:g}-{z1:g}: outlines have different corner counts'); continue
    M=mani(*prism(z0,a,z1,b))
    if M.status()!=m3.Error.NoError or M.is_empty(): bad.append(f'{nm} z {z0:g}-{z1:g}: not a closed solid ({M.status()})'); continue
    P.append(M)
  if not P: return np.zeros((0,3,3)),bad or ['no solids']
  U=m3.Manifold.batch_boolean(P,m3.OpType.Add).simplify(.005); return soup(U),bad
def read_stl(f,scale):
  d=open(f,'rb').read(); n=int.from_bytes(d[80:84],'little') if len(d)>=84 else -1
  if len(d)==84+50*n: T=np.frombuffer(d,np.dtype([('n','<f4',3),('v','<f4',(3,3)),('a','<u2')]),n,84)['v'].astype(float)
  else: T=np.array([l.split()[1:4] for l in d.decode('ascii','replace').splitlines() if l.strip().startswith('vertex')],float).reshape(-1,3,3)
  if not len(T): raise SystemExit(f'{f}: no triangles read')
  return T*scale
def model(path,scale=1.):
  """(triangles, faults, shape or None) of a .json shape or an .stl"""
  if path.lower().endswith('.stl'):
    T=read_stl(path,scale); V,F=np.unique(np.round(T.reshape(-1,3),4),axis=0,return_inverse=True); F=F.reshape(-1,3); F=F[(F[:,0]!=F[:,1])&(F[:,1]!=F[:,2])&(F[:,2]!=F[:,0])]
    M=mani(V,F)
    if M.status()!=m3.Error.NoError: return T,[f'STL is not one closed solid ({M.status()}): drawn as it is'],None
    # separate overlapping bodies are unioned, like the JSON's solids
    return soup(m3.Manifold.batch_boolean(M.decompose(),m3.OpType.Add).simplify(.005)),[],None
  s=json.load(open(path)); T,bad=build(s); return T,bad,s

# ---- sections and height maps, the same code for the model, today's mesh and the automatic result
def segs(T,z):
  """the triangles' cut at height z, each segment with the solid on its left"""
  z=z+.00137; up=T[:,:,2]>z; k=up.sum(1); T=T[(k==1)|(k==2)]; up=up[(k==1)|(k==2)]
  if not len(T): return np.zeros((0,2,2))
  one=up.sum(1)==1; odd=np.where(one,up.argmax(1),(~up).argmax(1)); r=np.arange(len(T)); a,b,c=T[r,odd],T[r,(odd+1)%3],T[r,(odd+2)%3]
  cut=lambda p,q:p[:,:2]+((z-p[:,2])/(q[:,2]-p[:,2]))[:,None]*(q[:,:2]-p[:,:2])
  s=np.stack([cut(a,b),cut(a,c)],1); s[one]=s[one][:,::-1]; s=s[:,::-1]; return s
def mask(b,T,z):
  G=b.G; s=segs(T,z); D=np.zeros((G.ny,G.nx+1)); R=loft.RES
  if not len(s): return np.zeros((G.ny,G.nx),bool)
  y=(s[:,:,1]-G.y0)/R-.5; x=(s[:,:,0]-G.x0)/R-.5; lo=np.clip(np.ceil(y.min(1)),0,G.ny).astype(int); hi=np.clip(np.ceil(y.max(1)),0,G.ny).astype(int); n=hi-lo; k=np.repeat(np.arange(len(s)),n)
  if len(k):
    row=np.arange(n.sum())-np.repeat(np.cumsum(n)-n,n)+lo[k]; t=(row-y[k,0])/(y[k,1]-y[k,0]); xc=x[k,0]+t*(x[k,1]-x[k,0]); np.add.at(D,(row,np.clip(np.ceil(xc),0,G.nx).astype(int)),np.where(y[k,1]>y[k,0],-1,1))
  return np.abs(np.cumsum(D,1)[:,:-1])>.5
def hmap(b,T):
  """top of the mesh over each cell (0 where there is none)"""
  G=b.G; H=np.zeros((G.ny,G.nx)); n=np.cross(T[:,1]-T[:,0],T[:,2]-T[:,0])[:,2]
  for t in T[np.abs(n)>1e-9]:
    x=(t[:,0]-G.x0)/loft.RES-.5; y=(t[:,1]-G.y0)/loft.RES-.5; i0,i1=max(0,int(np.ceil(y.min()))),min(G.ny-1,int(y.max())); j0,j1=max(0,int(np.ceil(x.min()))),min(G.nx-1,int(x.max()))
    if i1<i0 or j1<j0: continue
    X,Y=np.meshgrid(np.arange(j0,j1+1),np.arange(i0,i1+1)); D=(y[1]-y[2])*(x[0]-x[2])+(x[2]-x[1])*(y[0]-y[2]); A=((y[1]-y[2])*(X-x[2])+(x[2]-x[1])*(Y-y[2]))/D; B=((y[2]-y[0])*(X-x[2])+(x[0]-x[2])*(Y-y[2]))/D; C=1-A-B
    k=(A>=-1e-6)&(B>=-1e-6)&(C>=-1e-6); h=H[i0:i1+1,j0:j1+1]; h[k]=np.maximum(h[k],(A*t[0,2]+B*t[1,2]+C*t[2,2])[k])
  return H

# ---- distances (from the earlier spike's ev.py)
def sample(T,dens,rng):
  n=np.cross(T[:,1]-T[:,0],T[:,2]-T[:,0]); a=np.linalg.norm(n,axis=1)/2; T=T[a>1e-6]; a=a[a>1e-6]
  k=rng.choice(len(T),min(400000,int(a.sum()*dens)),p=a/a.sum()); u=rng.random((len(k),2)); u=np.where(u.sum(1,keepdims=True)>1,1-u,u)
  t=T[k]; return t[:,0]+u[:,:1]*(t[:,1]-t[:,0])+u[:,1:]*(t[:,2]-t[:,0]),k,T
def ptri(p,t):
  a,b,c=t[:,0],t[:,1],t[:,2]; best=np.full(len(p),np.inf)
  for x,y in ((a,b),(b,c),(c,a)):
    d=y-x; s=np.clip(((p-x)*d).sum(1)/np.maximum((d*d).sum(1),1e-12),0,1); best=np.minimum(best,np.linalg.norm(p-x-s[:,None]*d,axis=1))
  n=np.cross(b-a,c-a); n/=np.maximum(np.linalg.norm(n,axis=1),1e-12)[:,None]; h=((p-a)*n).sum(1); q=p-h[:,None]*n; ins=np.ones(len(p),bool)
  for x,y in ((a,b),(b,c),(c,a)): ins&=(np.cross(y-x,q-x)*n).sum(1)>=0
  return np.where(ins,np.abs(h),best)
def dist(pts,S,k,T,m=8):
  _,i=cKDTree(S).query(pts,k=m); return np.min([ptri(pts,T[k[i[:,j]]]) for j in range(m)],0)
class Ref:
  """what the LiDAR says, once per building"""
  def __init__(s,b):
    s.zs=np.arange(4.5,max(b.top,b.today[:,:,2].max())+1.5,STEP); s.R=[region(b,z) for z in s.zs]; s.area=np.array([r.sum() for r in s.R])*loft.RES**2
    rng=np.random.default_rng(1); z=b.p[:,2]; near=np.zeros(len(z),bool); ok=b.ins&b.keep&(z>4)&(b.d[b.i,b.j]>4)
    for zz,D in zip(s.zs,s.R):
      k=np.flatnonzero(ok&b.wall&(z>=zz-1.5)&(z<zz+1.5))
      if len(k): e=ndi.binary_dilation(D,iterations=4)&~ndi.binary_erosion(D,iterations=6); near[k]=e[b.i[k],b.j[k]]
    s.near=near; roof=ok&(b.d[b.i,b.j]-z<.4)&~b.wall
    def thin(m):
      k=np.flatnonzero(m&b.hold); _,u=np.unique(np.floor(b.p[k]/.5).astype(np.int64),axis=0,return_index=True); k=k[u]; return b.p[k if len(k)<15000 else rng.choice(k,15000,replace=False)]
    s.W,s.F=thin(near),thin(roof); a=b.p[(z>2)&b.ins]; s.tree=cKDTree(a if len(a)<1000000 else a[rng.choice(len(a),1000000,replace=False)])
def measure(b,r,T):
  rng=np.random.default_rng(1); c=loft.RES**2; A=[mask(b,T,z) for z in r.zs]; out=np.mean([(x&~b.G.mask).sum() for x in A])*c; A=[x&b.G.mask for x in A]; S,k,Q=sample(T,6,rng); w=dist(r.W,S,k,Q); f=dist(r.F,S,k,Q); s=S[S[:,2]>5]; s=s[rng.choice(len(s),min(len(s),30000),replace=False)]; e=r.tree.query(s)[0]
  sd=np.array([(x^y).sum() for x,y in zip(A,r.R)])*c
  return dict(out=out,area=100*sd.mean()/r.area.mean(),sd=sd,prof=np.array([a.sum() for a in A])*c,wall=np.minimum(w,5).mean(),wallm=np.median(w),roof=np.minimum(f,5).mean(),roofm=np.median(f),w1=100*(w<1).mean(),r1=100*(f<1).mean(),far=100*(e>1.5).mean(),tri=len(T))

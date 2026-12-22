# One generic rule for every tall building: slice the cloud, take the outer wall at each bearing, drop slices a straight wall explains.
import numpy as np,shapely,json,sys,pyarrow.parquet as pq,time
from concurrent.futures import ProcessPoolExecutor
from scipy.spatial import cKDTree
from scipy.ndimage import median_filter
sys.argv=['x'];src=open('/tmp/w/ept.py').read().split("for a in [(")[0];exec(src)
from math import radians,cos
t=pq.read_table('/tmp/w/building.parquet').to_pylist()
BL=[b for b in t if (b['height'] or 0)>=110 and 'Sutro' not in str(b['names'])]
BL.sort(key=lambda b:-b['height'])
N=180;DZ=3.0
def run(b):
  try:
    g=shapely.from_wkb(b['geometry']);c=g.centroid;lng,lat=c.x,c.y
    kx=111319.49*cos(radians(lat));ky=111319.49
    G=shapely.transform(g,lambda p:np.c_[(p[:,0]-lng)*kx,(p[:,1]-lat)*ky]);R=G.hausdorff_distance(shapely.Point(0,0))
    nm=b['id'][:8];fetch(nm,lng,lat,R+4,12);P=np.load(f'/tmp/w/{nm}.npy').astype(float);import os;os.remove(f'/tmp/w/{nm}.npy')
    P=P[(P[:,3]!=7)&(P[:,3]!=18)];I=shapely.contains_xy(G.buffer(1.5),P[:,0],P[:,1]);gr=np.percentile(P[~I,2],5);P=P[I];P[:,2]-=gr
    h,e=np.histogram(P[:,2],np.arange(0,345,1));top=e[np.where(h>60)[0][-1]]+1
    r=np.hypot(P[:,0],P[:,1]);a=(np.degrees(np.arctan2(P[:,1],P[:,0]))%360/(360/N)).astype(int)%N
    L=int(top//DZ);lev=(P[:,2]//DZ).astype(int);W=np.full((L,N),np.nan)
    dmax=np.zeros((N,));foot=np.array([G.boundary.intersection(shapely.LineString([(0,0),(200*np.cos(x),200*np.sin(x))])).hausdorff_distance(shapely.Point(0,0)) if True else 0 for x in np.radians((np.arange(N)+.5)*360/N)])
    H=np.zeros((L,N,int(R+4)*4+4));m=(lev<L)&(r<R+4);np.add.at(H,(lev[m],a[m],(r[m]*4).astype(int)),1)
    for l in range(L):
      # smooth over neighbours in height and bearing
      S=H[max(0,l-1):l+2].sum(0);S=S+np.roll(S,1,0)+np.roll(S,-1,0)
      for i in range(N):
        s=S[i];
        if s.max()<3: continue
        ok=np.where(s>=max(3,.2*s.max()))[0];W[l,i]=(ok[-1]+.5)/4
    # gaps: from the next slice down, else the footprint; walls never lean out over 2 m past the footprint
    prev=foot.copy()
    for l in range(L):
      bad=np.isnan(W[l]);W[l,bad]=prev[bad];W[l]=np.minimum(W[l],foot+1);prev=W[l]
    W=median_filter(W,(3,3),mode='nearest')
    keep=[0]; 
    def dp(i,j):
      if j-i<2:return
      f=(np.arange(i+1,j)-i)/(j-i);d=np.percentile(abs(W[i+1:j]-(W[i]+(W[j]-W[i])*f[:,None])),90,axis=1);k=int(d.argmax())
      if d[k]>.5: dp(i,i+1+k);keep.append(i+1+k);dp(i+1+k,j)
    dp(0,L-1);keep.append(L-1);keep=sorted(set(keep))
    z=np.array([0.]+[(k+.5)*DZ for k in keep[1:-1]]+[top]);Q=W[keep]
    def surf(z,Q,n=400000):
      rng=np.random.default_rng(1);zz=rng.random(n)*z[-1];aa=rng.integers(0,N,n);f=rng.random(n);k=np.clip(np.searchsorted(z,zz)-1,0,len(z)-2);u=(zz-z[k])/(z[k+1]-z[k])
      A=(Q[k,aa]*(1-u)+Q[k+1,aa]*u);Bb=(Q[k,(aa+1)%N]*(1-u)+Q[k+1,(aa+1)%N]*u);x0=np.radians((aa+.5)*360/N);x1=x0+2*np.pi/N
      p=np.c_[A*np.cos(x0)*(1-f)+Bb*np.cos(x1)*f,A*np.sin(x0)*(1-f)+Bb*np.sin(x1)*f,zz]
      s=np.sqrt(rng.random(n//4));ab=aa[:n//4];rr=Q[-1,ab]*s;return np.r_[p,np.c_[rr*np.cos(x0[:n//4]),rr*np.sin(x0[:n//4]),np.full(n//4,z[-1])]]
    rng=np.random.default_rng(2);M=P[(P[:,2]>12)&(P[:,2]<top)];q=M[rng.choice(len(M),min(len(M),20000),replace=False),:3]
    dl=cKDTree(surf(z,Q)).query(q)[0];db=cKDTree(surf(np.array([0,top]),np.array([foot,foot]))).query(q)[0]
    return dict(name=(b['names'] or {}).get('primary') or nm,h=float(top),levels=len(z),box=float((db<1).mean()),auto=float((dl<1).mean()),bm=float(np.median(db)),am=float(np.median(dl)),lng=lng,lat=lat,z=z.tolist(),r=Q.round(2).tolist())
  except Exception as e: return dict(name=str(b['id']),err=repr(e))
if __name__=='__main__':
    print(len(BL),'buildings >=110 m');T=time.time()
    import contextlib,io as _i
    with ProcessPoolExecutor(4) as ex: O=list(ex.map(run,BL[:36]))
    json.dump(O,open('/tmp/w/auto.json','w'))
    ok=[o for o in O if 'err' not in o]
    for o in ok: print(f"{o['name'][:34]:34} {o['h']:.0f}m levels {o['levels']:3} box {o['box']:.0%} -> auto {o['auto']:.0%}  median {o['bm']:.2f}->{o['am']:.2f}")
    print([o for o in O if 'err' in o][:3]);print('mean box',np.mean([o['box'] for o in ok]),'auto',np.mean([o['auto'] for o in ok]),'sec',time.time()-T)

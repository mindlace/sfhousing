import numpy as np,shapely
import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
from matplotlib.ticker import MultipleLocator
from kit import *
RED='#d0021b'
def north(b,a):
  d=np.radians(90-b.angle); v=np.array([np.cos(d),np.sin(d)]); a.annotate('N',xy=(.93,.93),xytext=(.93-.07*v[0],.93-.07*v[1]),xycoords='axes fraction',arrowprops=dict(arrowstyle='<-',lw=1.5) if 0 else dict(arrowstyle='-|>',lw=1.5),ha='center',va='center',fontsize=9)
def grid(a,x=5,y=5):
  a.set_aspect('equal'); a.xaxis.set_major_locator(MultipleLocator(x)); a.yaxis.set_major_locator(MultipleLocator(y)); a.set_axisbelow(True); a.grid(lw=.5,c='.8'); a.tick_params(labelsize=8,labelrotation=0)
  if x==5: a.xaxis.set_minor_locator(MultipleLocator(1)); a.yaxis.set_minor_locator(MultipleLocator(1)); a.grid(which='minor',lw=.25,c='.93')
def outl(a,g,**k):
  for q in loft.polys(g):
    for r in [q.exterior]+list(q.interiors): a.plot(*np.array(r.coords).T,**k); k.pop('label',None)
def slices(b,T,zs,fn,half=1.):
  n=len(zs); c=min(3,n); r=-(-n//c); q=b.reach.bounds; w,h=q[2]-q[0]+20,q[3]-q[1]+20; s=6.2/max(w,h) if max(w,h)<70 else 7.5/max(w,h)
  f,ax=plt.subplots(r,c,figsize=(c*(w*s+.6),r*(h*s+.7)),squeeze=False,layout='constrained')
  for a in ax.flat[n:]: a.axis('off')
  for a,z in zip(ax.flat,zs):
    k=np.abs(b.p[:,2]-z)<half; P=b.p[k]; I=b.ins[k]
    a.scatter(P[~I,0],P[~I,1],s=1,c='.75',lw=0); a.scatter(P[I,0],P[I,1],s=2.5,c='#1f4e9c',lw=0)
    for m in b.nbs: outl(a,m,c='#8e44ad',lw=1,ls=':')
    outl(a,b.fp,c='#2a9d3a',lw=1,ls='--')
    if T is not None:
      for t in segs(T,z): a.plot(*t.T,c=RED,lw=1.5)
    grid(a); a.set_xlim(q[0]-10,q[2]+10); a.set_ylim(q[1]-10,q[3]+10); a.set_title(f'z = {z:g} m (points within {half:g} m)',fontsize=10); north(b,a)
  f.suptitle(f'{b.lot}: blue LiDAR, grey outside the footprint, green footprint, purple neighbours'+(', red model' if T is not None else ''),fontsize=11); f.savefig(fn,dpi=100); plt.close(f); print(fn)
def roof(b,T,fn,above=None):
  G=b.G; D=np.where(G.mask&(b.d>0),b.d,np.nan); lo=above if above is not None else 0; q=b.reach.bounds; n=2 if T is not None else 1; w,h=q[2]-q[0]+4,q[3]-q[1]+4; k=9/max(w,h)
  f,ax=plt.subplots(1,n,figsize=(n*(w*k+1.2),h*k+.8),squeeze=False,layout='constrained'); ex=(G.x0,G.x0+G.nx*loft.RES,G.y0,G.y0+G.ny*loft.RES)
  for i,a in enumerate(ax[0]):
    if i==0: m=a.imshow(np.where(D>=lo,D,np.nan),origin='lower',extent=ex,cmap='nipy_spectral',vmin=lo,vmax=b.top+.5); a.set_title(f'{b.lot}: height of the highest point, m'+(f' (only above {lo:g})' if lo else ''),fontsize=10)
    else: m=a.imshow(D-hmap(b,T),origin='lower',extent=ex,cmap='RdBu_r',vmin=-6,vmax=6); a.set_title('LiDAR minus model, m (red: model too low, blue: too high)',fontsize=10)
    if T is not None:
      for e in edges(T):
        if np.hypot(*(e[1,:2]-e[0,:2]))>.05: a.plot(e[:,0],e[:,1],c='k' if i else 'w',lw=.7)
    f.colorbar(m,ax=a,shrink=.8); grid(a); a.set_axisbelow(False); a.set_xlim(q[0]-2,q[2]+2); a.set_ylim(q[1]-2,q[3]+2); north(b,a)
  f.savefig(fn,dpi=100); plt.close(f); print(fn)
def edges(T,deg=12):
  """the mesh's sharp edges as segments"""
  V,F=np.unique(np.round(T.reshape(-1,3),3),axis=0,return_inverse=True); F=F.reshape(-1,3); n=np.cross(T[:,1]-T[:,0],T[:,2]-T[:,0]); n/=np.maximum(np.linalg.norm(n,axis=1),1e-12)[:,None]
  E=np.sort(np.concatenate([F[:,[0,1]],F[:,[1,2]],F[:,[2,0]]]),1); t=np.tile(np.arange(len(F)),3); o=np.lexsort(E.T); E,t=E[o],t[o]; s=(E[1:]==E[:-1]).all(1); p=np.zeros(len(E),bool); p[1:]|=s; p[:-1]|=s
  k=np.flatnonzero(s); k=k[np.abs((n[t[k]]*n[t[k+1]]).sum(1))<np.cos(np.radians(deg))]; return V[np.concatenate([E[k],E[~p]])]
def elevation(b,T,fn):
  P=b.p[b.ins&(b.p[:,2]>-1)]; P=P[::max(1,len(P)//250000)]; q=b.reach.bounds; H=max(P[:,2].max(),30)+5
  f,ax=plt.subplots(1,2,figsize=(min(18,2.2+(q[2]-q[0]+q[3]-q[1]+20)*13/H),14),layout='constrained',gridspec_kw=dict(width_ratios=[q[2]-q[0]+10,q[3]-q[1]+10]))
  for a,(u,v,t,fl) in zip(ax,((0,1,'from -y (x across)',1),(1,0,'from +x (y across)',-1))):
    m=np.median(P[:,v]); near=(P[:,v]-m)*fl<0; a.scatter(P[~near,u],P[~near,2],s=.4,c='#e8a33d',lw=0); a.scatter(P[near,u],P[near,2],s=.4,c='#1f4e9c',lw=0)
    if T is not None:
      E=edges(T); 
      for e in E: a.plot(e[:,u],e[:,2],c=RED,lw=.5,alpha=.6)
      t2=T[:,:,[u,2]]; ar=np.abs(cross2(t2[:,1]-t2[:,0],t2[:,2]-t2[:,0])); outl(a,shapely.union_all(shapely.polygons(t2[ar>1e-3])).buffer(.02).buffer(-.02),c=RED,lw=1.6)
    grid(a,10 if q[2]-q[0]>25 else 5,10); a.xaxis.set_minor_locator(MultipleLocator(5)); a.grid(which='minor',axis='x',lw=.3,c='.9'); a.set_xlim(q[2*0+u]-5,q[2+u]+5); a.set_ylim(-3,H); a.set_title(f'{b.lot} {t}\nblue nearer half, orange far half',fontsize=10)
  f.savefig(fn,dpi=100); plt.close(f); print(fn)
def render(T,c,s,h,w,az,el,pts=None):
  a,e=np.radians(az),np.radians(el); r=np.array([np.cos(a),np.sin(a),0]); f=np.array([-np.sin(a)*np.cos(e),np.cos(a)*np.cos(e),-np.sin(e)]); u=np.cross(r,f)
  Z=np.full((h,w),1e9); I=np.full((h,w,3),1.); Nn=np.zeros((h,w,3)); P=lambda q:np.stack([w/2+(q-c)@r*s,h/2-(q-c)@u*s,(q-c)@f],-1)
  if pts is not None:
    q=P(pts); x,y=q[:,0].astype(int),q[:,1].astype(int); k=(x>=0)&(x<w)&(y>=0)&(y<h); x,y,d,zz=x[k],y[k],q[k,2],pts[k,2]; o=np.argsort(-d); I[y[o],x[o]]=plt.cm.viridis((zz[o]-zz.min())/np.ptp(zz))[:,:3]; return I
  n=np.cross(T[:,1]-T[:,0],T[:,2]-T[:,0]); ln=np.linalg.norm(n,axis=1); T=T[ln>1e-6]; n=n[ln>1e-6]/ln[ln>1e-6,None]; q=P(T); L=-.35*r-.75*f*np.array([1,1,0])+np.array([0,0,.75]); L/=np.linalg.norm(L)
  for t,m in zip(q,n):
    if m@f>0: m=-m
    x0,x1=int(max(0,np.floor(t[:,0].min()))),int(min(w-1,np.ceil(t[:,0].max()))); y0,y1=int(max(0,np.floor(t[:,1].min()))),int(min(h-1,np.ceil(t[:,1].max())))
    if x1<x0 or y1<y0: continue
    D=(t[1,1]-t[2,1])*(t[0,0]-t[2,0])+(t[2,0]-t[1,0])*(t[0,1]-t[2,1])
    if abs(D)<1e-9: continue
    X,Y=np.meshgrid(np.arange(x0,x1+1)+.5,np.arange(y0,y1+1)+.5); A=((t[1,1]-t[2,1])*(X-t[2,0])+(t[2,0]-t[1,0])*(Y-t[2,1]))/D; B=((t[2,1]-t[0,1])*(X-t[2,0])+(t[0,0]-t[2,0])*(Y-t[2,1]))/D; C=1-A-B
    d=A*t[0,2]+B*t[1,2]+C*t[2,2]; z=Z[y0:y1+1,x0:x1+1]; k=(A>=-1e-6)&(B>=-1e-6)&(C>=-1e-6)&(d<z); z[k]=d[k]; Nn[y0:y1+1,x0:x1+1][k]=m; I[y0:y1+1,x0:x1+1][k]=np.array([.86,.84,.8])*(.45+.6*max(0,m@L))
  g=np.zeros((h,w),bool)
  for ax in (0,1):
    dn=np.abs(np.diff(Nn,axis=ax)).sum(-1)>.12; dz=np.abs(np.diff(np.where(Z>1e8,1e4,Z),axis=ax))>4; g[(slice(0,-1),slice(None)) if ax==0 else (slice(None),slice(0,-1))]|=dn|dz
  I[g]*=.5; return np.clip(I,0,1)
VIEWS=((30,45,'high, like the map'),(210,45,'high, from behind'),(-35,14,'low'))
def sheet(b,T,fn,cap={},only=False):
  c=shapely.centroid(b.reach); H=max(b.top,b.today[:,:,2].max()) ; q=b.reach.bounds; dg=np.hypot(q[2]-q[0],q[3]-q[1]); P=b.p[b.ins&(b.p[:,2]>0)]; P=P[::max(1,len(P)//400000)]
  cols=[('LiDAR points',None,P),('today',b.today,None),('automatic',b.auto,None)]+([('model',T,None)] if T is not None else [])
  if only: cols=cols[-1:]
  w=430; im=[]
  for az,el,t in VIEWS:
    e=np.radians(el); need=H*np.cos(e)+dg*np.sin(e); s=min(w/(dg*1.04),(760 if not only else 1000)/need); h=int(need*s*1.05); im.append([render(M,np.array([c.x,c.y,H/2]),s,h,w,az,el,p) for _,M,p in cols])
  f,ax=plt.subplots(len(VIEWS),len(cols),figsize=(len(cols)*w/100,sum(r[0].shape[0] for r in im)/100+1),gridspec_kw=dict(height_ratios=[r[0].shape[0] for r in im]),squeeze=False,layout='constrained')
  for i,r in enumerate(im):
    for j,m in enumerate(r): ax[i,j].imshow(m); ax[i,j].axis('off'); ax[i,j].set_title((f'{cols[j][0]}  {cap.get(cols[j][0],"")}' if i==0 else '')+('\n' if i==0 and j==0 else '')+(VIEWS[i][2] if j==0 else ''),fontsize=11)
  f.savefig(fn,dpi=100); plt.close(f); print(fn)

"""One-off: extract the eight buildings' LiDAR, today's mesh and the automatic result into data/<lot>.npz, all in the local frame."""
import os,sys,glob,json,pickle,time
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
import numpy as np,shapely
from multiprocessing import Pool
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__))); SP=ROOT+'/../loft-spike'
WANT={'8a0c28c7':'3719450','3225016c':'0259026','f724852a':'3722080','ecb28ae9':'3725129','655077b8':'3748033','0d06ccfb':'3736A001','e94fb188':'0240003','7f4fa3a7':'0234017'}
def points(r,m=12):
  from common import WT; import laspy
  from sfh_lidar import ept,rasterize
  def g(url,path):
    if os.path.exists(path): return path
    raise RuntimeError('missing in cache '+path)
  ept._get=g
  b=r['fp'].bounds; dx,dy=r['shift_dx'],r['shift_dy']; bb=(b[0]+dx-m,b[1]+dy-m,b[2]+dx+m,b[3]+dy+m)
  E=ept.Ept(rasterize.EPT_URL,os.path.expanduser('~/.cache/sfhousing/ept')); b3=rasterize._bbox_3857(bb); out=[]
  for k,_ in E.nodes_for(b3):
    try: l=laspy.read(E.node_path(k))
    except RuntimeError as e: print(e); continue
    x,y=np.asarray(l.x),np.asarray(l.y); q=(x>=b3[0])&(x<=b3[2])&(y>=b3[1])&(y<=b3[3])&~np.isin(np.asarray(l.classification),(7,18))
    if not q.any(): continue
    X,Y=rasterize.TO_7131.transform(x[q],y[q]); out.append(np.column_stack([X-dx,Y-dy,np.asarray(l.z)[q]-r['ground_m'],np.asarray(l.gps_time)[q]]))
  return np.concatenate(out)
def today(bid):
  import pyarrow.parquet as pq; from common import raw; from pyproj import Transformer
  t=pq.read_table(raw('9f35a7e5'),columns=['bid','vertices','indices'],filters=[('bid','=',bid)]).to_pylist()[0]
  v=np.frombuffer(t['vertices'],np.dtype([('x','<i4'),('y','<i4'),('z','<u2'),('n','i1',3),('g','u1')])); i=np.frombuffer(t['indices'],'<u4').reshape(-1,3)
  W=20037508.342789244; X=v['x']/2**28*2*W-W; Y=W-v['y']/2**28*2*W; X,Y=Transformer.from_crs('EPSG:3857','EPSG:7131',always_xy=True).transform(X,Y)
  return np.column_stack([X,Y,v['z']/10.])[i]
def rot(a): c,s=np.cos(np.radians(a)),np.sin(np.radians(a)); return np.array([[c,-s],[s,c]])
def work(a):
  import loft
  r,nb=a; t=time.time(); lot=WANT[r['bid'][:8]]; p=points(r); c=r['fp'].centroid; O=np.round([c.x,c.y],3)
  q=np.array(shapely.minimum_rotated_rectangle(r['fp']).exterior.coords); e=np.diff(q,axis=0); k=np.argmax(np.hypot(*e.T)); a0=np.degrees(np.arctan2(e[k,1],e[k,0]))
  # wall points: well below the top of their surroundings; the bearing is where they line up best
  G=loft.Grid(r['fp'],nb); d=G.dsm(p,0.); from scipy import ndimage as ndi
  i,j=G.ij(p[:,0],p[:,1]); ins=G.mask[i,j]; w=ins&(ndi.maximum_filter(d,7)[i,j]-p[:,2]>1.5)&(p[:,2]>4); P=p[w,:2]-O; P=P[::max(1,len(P)//60000)]
  def sharp(a):
    L=P@rot(a); return sum((np.histogram(L[:,n],np.arange(-150,150,.2))[0].astype(float)**2).sum() for n in (0,1))
  A=a0+np.arange(-4,4.01,.1); a1=A[int(np.argmax([sharp(x) for x in A]))]; ang=round((a1+45)%90-45,1); M=rot(ang)
  loc=lambda x:np.column_stack([(x[:,:2]-O)@M,*( [x[:,2]] if x.shape[1]>2 else [])])
  gl=lambda g:shapely.transform(g,loc); tl=lambda T:loc(T.reshape(-1,3)).reshape(-1,3,3)
  P3=loc(p); hold=(np.floor(p[:,3]*1e6).astype(np.int64)*2654435761%2**32)/2**32<.2
  sh,_=pickle.load(open(glob.glob(f"{SP}/res_main/{r['bid']}*")[0],'rb')); 
  meta=dict(bid=r['bid'],lot=lot,origin=O.tolist(),angle=float(ang),footprint_angle=round(float((a0+45)%90-45),1),ground_m=r['ground_m'],shift=[r['shift_dx'],r['shift_dy']],shift_source=r['shift_source'],flagged=r['reg_flagged'],lat=r['lat'],lng=r['lng'],fp=shapely.to_wkt(gl(r['fp']),3),nbs=[shapely.to_wkt(gl(n),3) for n in nb])
  T=tl(today(r['bid'])); R=tl(loft.tris(sh['P']))
  np.savez_compressed(f'{ROOT}/data/{lot}.npz',p=P3.astype('f4'),hold=hold,today=T,auto=R,meta=json.dumps(meta))
  return f"{lot} {r['bid'][:8]} {len(p)} pts, angle {ang} (footprint {meta['footprint_angle']}), today {len(T)} tri, auto {len(R)} tri, {time.time()-t:.0f} s"
if __name__=='__main__':
  L,NB=pickle.load(open(SP+'/blds.pkl','rb')); J=[(r,NB[r['bid']]) for r in L if r['bid'][:8] in WANT]
  with Pool(4) as P:
    for s in P.imap_unordered(work,J): print(s,flush=True)

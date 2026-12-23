import time,numpy as np,os
from common import *
from multiprocessing import Pool
import laspy
from sfh_lidar import ept,rasterize
def _get(url,path):
  if os.path.exists(path): return path
  raise RuntimeError('missing in cache '+path)
ept._get=_get
E=None
def work(a):
  global E
  bid,bb,dx,dy=a; t=time.time()
  if E is None: E=ept.Ept(rasterize.EPT_URL,os.path.expanduser('~/.cache/sfhousing/ept'))
  b3=rasterize._bbox_3857(bb); out=[]
  for k,_ in E.nodes_for(b3):
    l=laspy.read(E.node_path(k)); x,y=np.asarray(l.x),np.asarray(l.y)
    m=(x>=b3[0])&(x<=b3[2])&(y>=b3[1])&(y<=b3[3])&~np.isin(np.asarray(l.classification),(7,18))
    if not m.any(): continue
    X,Y=rasterize.TO_7131.transform(x[m],y[m])
    q=(X>=bb[0])&(X<bb[2])&(Y>=bb[1])&(Y<bb[3])
    out.append(np.column_stack([X[q]-dx,Y[q]-dy,np.asarray(l.z)[m][q],np.asarray(l.classification)[m][q],np.asarray(l.return_number)[m][q],np.asarray(l.number_of_returns)[m][q],np.asarray(l.point_source_id)[m][q],np.asarray(l.gps_time)[m][q]]))
  p=np.concatenate(out); np.save(f'{H}/pts/{bid}.npy',p)
  return bid,len(p),time.time()-t
if __name__=='__main__':
  L=load(); t=time.time(); J=[]
  for r in L:
    b=r['fp'].bounds; dx,dy=r['shift_dx'],r['shift_dy']
    J.append((r['bid'],(b[0]+dx-5,b[1]+dy-5,b[2]+dx+5,b[3]+dy+5),dx,dy))
  with Pool(6) as P:
    res=list(P.imap_unordered(work,J,chunksize=1))
  n=[x[1] for x in res]; print(len(res),'pts',sum(n),min(n),max(n),'cpu s',sum(x[2] for x in res),'wall',time.time()-t)

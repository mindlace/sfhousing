"""All points (every class, noise too) within 70 m of the western span's axis -> pts.npz."""
import os,sys,numpy as np,laspy
sys.path.insert(0,'/Users/mindlace/Projects/sfhousing/.claude/worktrees/bridge-models/pipeline/lidar-raster')
sys.dont_write_bytecode=True
from concurrent.futures import ThreadPoolExecutor
from pyproj import Transformer
from sfh_lidar.ept import Ept
D=os.path.dirname(os.path.abspath(__file__))
LON,LAT=-122.3785,37.7977
AE=f'+proj=aeqd +lat_0={LAT} +lon_0={LON} +ellps=WGS84'
T=Transformer.from_crs('EPSG:3857',AE,always_xy=True)
L=Transformer.from_crs('EPSG:4326',AE,always_xy=True)
M=Transformer.from_crs('EPSG:4326','EPSG:3857',always_xy=True)
a=np.array([-122.3672,37.80816]);b=np.array([-122.38838,37.78839])
A=np.array(L.transform(*b));B=np.array(L.transform(*a)); u=(B-A)/np.hypot(*(B-A)); n=np.array([-u[1],u[0]])
print('axis',A,B,np.degrees(np.arctan2(u[0],u[1])))
s0=-500; s1=np.hypot(*(B-A))+350; R=70
e=Ept('https://s3-us-west-2.amazonaws.com/usgs-lidar-public/CA_SanFrancisco_1_B23/ept.json',os.path.expanduser('~/.cache/sfhousing/ept'))
inv=Transformer.from_crs(AE,'EPSG:3857',always_xy=True)
keys={}
for s in np.arange(s0,s1,60):
  c=[A+u*(s+i*60)+n*j for i in (0,1) for j in (-R,R)]
  X,Y=inv.transform([p[0] for p in c],[p[1] for p in c])
  for k,m in e.nodes_for((min(X),min(Y),max(X),max(Y))): keys[k]=m
print('nodes',len(keys),'points',sum(keys.values()),flush=True)
miss=[k for k in keys if not os.path.exists(os.path.join(e.cache,'n',k+'.laz'))]; print('to download',len(miss),flush=True)
def rd(k):
  las=laspy.read(e.node_path(k)); x,y=T.transform(np.asarray(las.x),np.asarray(las.y))
  s=(x-A[0])*u[0]+(y-A[1])*u[1]; t=(x-A[0])*n[0]+(y-A[1])*n[1]
  q=(s>s0)&(s<s1)&(abs(t)<R)
  return (x[q].astype('f4'),y[q].astype('f4'),np.asarray(las.z)[q].astype('f4'),np.asarray(las.classification)[q].astype('u1'),np.asarray(las.intensity)[q],np.asarray(las.return_number)[q].astype('u1'),np.asarray(las.number_of_returns)[q].astype('u1'),np.asarray(las.point_source_id)[q],np.asarray(las.gps_time)[q])
with ThreadPoolExecutor(6) as p: r=list(p.map(rd,sorted(keys)))
o={k:np.concatenate([q[i] for q in r]) for i,k in enumerate(['x','y','z','c','i','r','n','p','t'])}
print(len(o['x']),dict(zip(*map(lambda v:v.tolist(),np.unique(o['c'],return_counts=True)))),dict(zip(*map(lambda v:v.tolist(),np.unique(o['p'],return_counts=True)))))
np.savez(D+'/pts.npz',**o)

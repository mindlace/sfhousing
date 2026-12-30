"""Reads every point (all classes, noise too) within 75 m of the bridge's line; saves pts.npz in an unrotated aeqd frame."""
import sys,os
sys.path.insert(0,'/Users/mindlace/Projects/sfhousing/.claude/worktrees/bridge-models/pipeline/lidar-raster')
import numpy as np, laspy
from concurrent.futures import ThreadPoolExecutor
from pyproj import Transformer
from sfh_lidar.ept import Ept
OUT=os.path.dirname(os.path.abspath(__file__))
URL='https://s3-us-west-2.amazonaws.com/usgs-lidar-public/CA_SanFrancisco_1_B23/ept.json'
e=Ept(URL,os.path.expanduser('~/.cache/sfhousing/ept'))
LAT0,LON0=37.8197,-122.47845
P=f'+proj=aeqd +lat_0={LAT0} +lon_0={LON0} +ellps=WGS84'
t=Transformer.from_crs('EPSG:3857',P,always_xy=True); ll=Transformer.from_crs('EPSG:4326',P,always_xy=True)
back=Transformer.from_crs(P,'EPSG:3857',always_xy=True)
line=np.array([ll.transform(*p) for p in [(-122.47652,37.80805),(-122.47775,37.8128),(-122.4779,37.8140),(-122.47922,37.8255),(-122.4800,37.8305),(-122.4808,37.8323)]])
R=75
def dist(x,y):
  d=np.full(len(x),1e9)
  for a,b in zip(line[:-1],line[1:]):
    v=b-a; s=np.clip(((x-a[0])*v[0]+(y-a[1])*v[1])/(v@v),0,1)
    d=np.minimum(d,np.hypot(x-a[0]-s*v[0],y-a[1]-s*v[1]))
  return d
keys={}
for a,b in zip(line[:-1],line[1:]):
  n=max(2,int(np.hypot(*(b-a))/60)+1)
  for s in np.linspace(0,1,n):
    c=a+s*(b-a); X,Y=back.transform([c[0]-R-30,c[0]+R+30],[c[1]-R-30,c[1]+R+30])
    for k,m in e.nodes_for((X[0],Y[0],X[1],Y[1])): keys[k]=m
ks=sorted(keys); print('nodes',len(ks),'points',sum(keys.values()),'cached',sum(os.path.exists(os.path.join(e.cache,'n',k+'.laz')) for k in ks),flush=True)
out=[]
with ThreadPoolExecutor(8) as pool:
  for p in pool.map(e.node_path,ks):
    l=laspy.read(p); x,y=t.transform(np.asarray(l.x),np.asarray(l.y)); m=dist(x,y)<R
    if m.any(): out.append((x[m],y[m],np.asarray(l.z)[m],np.asarray(l.classification)[m].astype('u1'),np.asarray(l.return_number)[m].astype('u1'),np.asarray(l.number_of_returns)[m].astype('u1'),np.asarray(l.point_source_id)[m],np.asarray(l.intensity)[m]))
c=[np.concatenate(q) for q in zip(*out)]
np.savez(OUT+'/pts.npz',x=c[0],y=c[1],z=c[2].astype('f4'),cls=c[3],ret=c[4],nret=c[5],src=c[6],inten=c[7])
print(len(c[0]),np.unique(c[3],return_counts=True),np.unique(c[6],return_counts=True), c[2].min(),c[2].max())

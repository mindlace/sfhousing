"""Final frame: origin = W4 plan centre on the axis midway between the cables. Writes bbw.npz sorted by X."""
import numpy as np,os
from pyproj import Transformer
D=os.path.dirname(os.path.abspath(__file__)); d=np.load(D+'/pts.npz')
AE0='+proj=aeqd +lat_0=37.7977 +lon_0=-122.3785 +ellps=WGS84'
b=np.radians(40.36712616488653); s0,t0=79.0,(3.56993e-5*79+.843079+3.28032e-5*79-19.28379)/2
E,N=s0*np.sin(b)-t0*np.cos(b), s0*np.cos(b)+t0*np.sin(b)
lon,lat=Transformer.from_crs(AE0,'EPSG:4326',always_xy=True).transform(E,N)
lon,lat=round(lon,7),round(lat,7); B=40.36713-0.00196; print('origin',lon,lat,'bearing',B)
AE=f'+proj=aeqd +lat_0={lat} +lon_0={lon} +ellps=WGS84'
T=Transformer.from_crs(AE0,AE,always_xy=True)
e,n=T.transform(d['x'].astype(float),d['y'].astype(float)); b=np.radians(B)
X=(e*np.sin(b)+n*np.cos(b)).astype('f4'); Y=(-e*np.cos(b)+n*np.sin(b)).astype('f4')
o=np.argsort(X,kind='stable')
np.savez(D+'/bbw.npz',X=X[o],Y=Y[o],Z=d['z'][o],c=d['c'][o],i=d['i'][o],r=d['r'][o],n=d['n'][o],p=d['p'][o],t=d['t'][o])
import json; json.dump(dict(lon=lon,lat=lat,bearing=B),open(D+'/frame.json','w'))

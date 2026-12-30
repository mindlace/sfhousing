import numpy as np,os,json,sys
import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
D=os.path.dirname(os.path.abspath(__file__)); _d=np.load(D+'/bbw.npz')
X,Y,Z,C,R,NR,PS=(_d[k] for k in('X','Y','Z','c','r','n','p'))
fr=json.load(open(D+'/frame.json'))
from pyproj import Transformer
_T=Transformer.from_crs('EPSG:4326',f"+proj=aeqd +lat_0={fr['lat']} +lon_0={fr['lon']} +ellps=WGS84",always_xy=True)
_b=np.radians(fr['bearing'])
def toXY(lon,lat):
  e,n=_T.transform(lon,lat); e,n=np.asarray(e),np.asarray(n); return e*np.sin(_b)+n*np.cos(_b),-e*np.cos(_b)+n*np.sin(_b)
def toLL(x,y):
  x,y=np.asarray(x,float),np.asarray(y,float); return _T.transform(x*np.sin(_b)-y*np.cos(_b),x*np.cos(_b)+y*np.sin(_b),direction='INVERSE')
def sl(a,b,noise=False):
  i,j=np.searchsorted(X,[a,b]); x,y,z,c=X[i:j],Y[i:j],Z[i:j],C[i:j]
  if not noise: k=c!=7; x,y,z,c=x[k],y[k],z[k],c[k]
  return x,y,z,c
def decks():
  p=os.path.expanduser('~/.cache/sfhousing/raw/f2bb69855ebf799b27dc5cc92dcb56a87ecf0b385642d5104d610e2414297d9d'); o={}
  for q in json.load(open(p)):
    if q.get('structure')=='bay-bridge-west':
      s=np.array(q['stations']); x,y=toXY(s[:,0],s[:,1]); f=x[0]>x[-1]
      a=np.column_stack([x,y,s[:,2],s[:,3],s[:,4]])
      if f: a=np.column_stack([x,y,s[:,2],s[:,4],s[:,3]])[::-1]   # now left/right seen towards +X
      o['lower' if q['rule']=='lower' else 'upper']=a
  return o
def den(ax,a,b,ra,rb,res,asp='equal'):
  h,_,_=np.histogram2d(a,b,[np.arange(ra[0],ra[1]+res,res),np.arange(rb[0],rb[1]+res,res)])
  ax.imshow(np.log1p(h.T),origin='lower',extent=[ra[0],ra[1],rb[0],rb[1]],aspect=asp,cmap='magma',interpolation='nearest'); return h

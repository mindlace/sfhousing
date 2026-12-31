"""What the scripts of "Settled for the model" share. Points: scratch/bridge-fit/bay-bridge-west.f32
(points.py), sorted by X. v = height over the upper road's line."""
import numpy as np,os
import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
ROOT=os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)),*['..']*6))
OUT=os.path.join(ROOT,'scratch/bbw'); os.makedirs(OUT,exist_ok=True)
P=np.memmap(ROOT+'/scratch/bridge-fit/bay-bridge-west.f32','<f4','r').reshape(-1,3); _x=np.asarray(P[:,0])
def sl(a,b):
  i,j=np.searchsorted(_x,[a,b]); q=np.asarray(P[i:j],float); return q[:,0],q[:,1],q[:,2]
def den(ax,a,b,ra,rb,res=.1,asp='equal',cap=None):
  h,_,_=np.histogram2d(a,b,[np.arange(ra[0],ra[1]+res,res),np.arange(rb[0],rb[1]+res,res)])
  if cap: h=np.minimum(h,cap)
  ax.imshow(np.log1p(h.T),origin='lower',extent=[ra[0],ra[0]+h.shape[0]*res,rb[0],rb[0]+h.shape[1]*res],aspect=asp,cmap='magma',interpolation='nearest'); ax.grid(alpha=.3); return h
def pk(v,lo,hi,b=.1,fr=.04,mn=15,smooth=False):
  """The histogram's peaks: (place, count)."""
  h,e=np.histogram(v,np.arange(lo,hi+b,b)); m=max(mn,h.sum()*fr)
  return [(round(float(e[k]+b/2),2),int(h[k])) for k in range(1,len(h)-1) if h[k]>=m and h[k]>=h[k-1] and h[k]>h[k+1]]
def ticks(ax,dx,dy):
  a,b=ax.get_xlim(); c,d=ax.get_ylim(); ax.set_xticks(np.arange(np.ceil(a/dx)*dx,b+1e-6,dx)); ax.set_yticks(np.arange(np.ceil(c/dy)*dy,d+1e-6,dy)); ax.tick_params(labelsize=7)

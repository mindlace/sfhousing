import numpy as np
D='/private/tmp/claude-501/s/805967594008/scratchpad/ggb/'
def load():
  d=np.load(D+'f.npz'); return tuple(d[k] for k in('u','v','z','c','ret','nret','src','inten'))
def dens(ax,a,b,ra,rb,res,cmap='gray_r',vmax=None):
  h,_,_=np.histogram2d(a,b,[np.arange(ra[0],ra[1]+res,res),np.arange(rb[0],rb[1]+res,res)])
  g=np.log1p(h.T); ax.imshow(g,origin='lower',extent=(ra[0],ra[0]+h.shape[0]*res,rb[0],rb[0]+h.shape[1]*res),cmap=cmap,vmax=vmax or np.percentile(g[g>0],99) if (g>0).any() else 1,interpolation='nearest',aspect='equal')
import json,os
def deckline():
  """top of the drawn road deck at u: mean of the two carriageway lines."""
  L=[np.array(x['st']) for x in json.load(open(D+'deck.json')) if x['paint']=='highway']
  def f(q):
    r=[]
    for s in L:
      s=s[np.argsort(s[:,0])]; r.append(np.interp(q,s[:,0],s[:,2]))
    return np.mean(r,0)
  return f
def faces(a,thr=.25,res=.05):
  h,e=np.histogram(a,np.arange(np.floor(a.min()),a.max()+2*res,res)); h=np.convolve(h,np.ones(3)/3,'same')
  i=np.flatnonzero(h>thr*np.sort(h)[-4:].mean()); return round(e[i[0]],2),round(e[i[-1]+1],2)
def peaks(a,res=.1,thr=.2,lo=None,hi=None,gap=.4):
  """layers: [from,to,count] where the density stands over thr*max"""
  h,e=np.histogram(a,np.arange(lo if lo is not None else a.min(),(hi if hi is not None else a.max())+res,res))
  on=np.flatnonzero(h>thr*np.sort(h)[-3:].mean()); out=[]
  for i in on:
    if out and e[i]-out[-1][1]<=gap: out[-1][1]=e[i+1]; out[-1][2]+=h[i]
    else: out.append([e[i],e[i+1],h[i]])
  return [(round(float(p),2),round(float(q),2),int(n)) for p,q,n in out]

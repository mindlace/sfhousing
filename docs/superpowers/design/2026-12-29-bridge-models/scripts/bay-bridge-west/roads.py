"""The upper road's line (scratch/bbw/road.npz: x, up, every 5 m) and the lower road's own points:
lower-road.csv, about a row every 20 m."""
import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from sb import *
xs=np.arange(-1760,1601,5.); up=np.full(len(xs),np.nan); i0=int(np.argmin(abs(xs+1000)))
def step(k,z0):
  x,y,z=sl(xs[k]-2.5,xs[k]+2.5); q=(abs(y)<7)&(abs(z-z0)<.7); return np.median(z[q]) if q.sum()>40 else np.nan
for rng in (range(i0,len(xs)),range(i0-1,-1,-1)):
  z0=67.2; s=0
  for k in rng:
    m=step(k,z0)
    if np.isfinite(m): up[k]=m
    p=up[k-1] if rng.step>0 else up[min(k+1,len(xs)-1)]
    d=(m-p) if np.isfinite(m) and np.isfinite(p) and k!=i0 else 0; z0=(m if np.isfinite(m) else z0)+np.clip(d,-.3,.3)
g=np.isfinite(up); np.savez(OUT+'/road.npz',x=xs[g],up=up[g]); road=lambda t:np.interp(t,xs[g],up[g])
print([(int(a),round(float(b),2)) for a,b in zip(xs,up)][::20])
# levelled sections: where the lower road shows
f,ax=plt.subplots(2,3,figsize=(36,18)); ax=ax.ravel()
for b,(l,h,t) in zip(ax,((-1690,-1600,'land W'),(-1585,-1450,'land E'),(-1420,-1100,'W1-W2'),(-1060,-400,'W2-W3'),(400,1060,'W5-W6'),(1110,1430,'W6-YBI'))):
  x,y,z=sl(l,h); v=z-road(x); den(b,y,v,(-13,13),(-12.5,1.5),.05); b.set_title(t); ticks(b,1,.5)
plt.tight_layout(); plt.savefig(OUT+'/sect.png',dpi=48)
# all lower-road points: |Y| < 8.6 (inside the barriers at 9.3; the chord starts at 9.5), 7.4 to 8.7 under the upper road (the chord's top is 9.28 under)
rows=[]; tot=0
for t in np.arange(-1682,1446,20.):
  x,y,z=sl(t-10,min(t+10,1446)); v=z-road(x); q=(abs(y)<8.6)&(v>-8.7)&(v<-7.4)
  if q.sum()<8: continue
  h,e=np.histogram(v[q],np.arange(-8.7,-7.39,.1)); h2=h[:-1]+h[1:]; c=e[h2.argmax()+1]; k=q&(abs(v-c)<.15)
  if k.sum()<8 or k.sum()<.5*q.sum(): continue
  tot+=k.sum(); rows.append((t,np.median(x[k]),np.median(z[k]-road(x[k]))+road(np.median(x[k])),k.sum(),np.median(v[k]),z[k].std(),abs(y[k]).min(),np.median(y[k])))
r=np.array(rows); print('stations of 20 m',len(r),'points',tot,'under the upper road: pct 1 5 50 95 99',np.round(np.percentile(r[:,4],[1,5,50,95,99]),2))
for a,b in ((-1693,-1590),(-1590,-1446),(-1434,-1085),(-1083,-380),(-379,-30),(-30,30),(30,379),(380,1083),(1084,1447)):
  k=(r[:,0]>a)&(r[:,0]<b); print((a,b),k.sum(),int(r[k,3].sum()),np.round(np.percentile(r[k,4],[0,50,100]),2) if k.any() else '')
out=r; H=os.path.dirname(os.path.abspath(__file__))
with open(H+'/lower-road.csv','w') as fh:
  fh.write('x,z,count,under_upper\n'+''.join('%.1f,%.2f,%d,%.2f\n'%(a[1],a[2],a[3],a[4]) for a in out))
print(len(out),'rows; gaps over 25 m:',[(round(float(a),0),round(float(b),0)) for a,b in zip(out[:-1,1],out[1:,1]) if b-a>25]); print('rows off 8.05 by over .12:',[(round(float(a[1])),round(float(a[4]),2),int(a[3])) for a in out if abs(a[4]+8.05)>.12])

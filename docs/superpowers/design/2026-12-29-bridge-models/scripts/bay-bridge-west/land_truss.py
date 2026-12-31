"""The trusses over land: each diagonal and post on its own, chords, faces, ends."""
import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from sb import *
r=np.load(OUT+'/road.npz'); road=lambda t:np.interp(t,r['x'],r['up'])
x,y,z=sl(-1710,-1430); a=abs(y); v=z-road(x)
B=(a>10.85)&(a<12.25)
# posts: narrow vertical lines between v -8.5 and -2 
q=B&(v<-2)&(v>-6.4); h,e=np.histogram(x[q],np.arange(-1710,-1430,.2)); 
print('vertical lines',[(round(float(c+.1),1),int(k)) for c,k in zip(e,h) if k>=24])
# each bar on its own: lines v=g(x-xm)+mid, search g and xm
def bar(x0,s,w=2.2):
  best=None
  for g in np.arange(.95,1.5,.01):
    u=(x-x0)-(v+5.15)/(s*g); q=B&(abs(u)<w)&(v>-9.3)&(v<-.9)&(abs(v+7.3)>.8)
    h,e=np.histogram(u[q],np.arange(-w,w+.02,.05)); hh=h[1:]+h[:-1]
    # edges: two lines, the sum of the two strongest bins 0.9-1.5 apart
    i=hh.argmax(); c=(hh**2).sum()/max(1,q.sum())
    if best is None or c>best[0]: best=(c,g,q.sum())
  g=best[1]; u=(x-x0)-(v+5.15)/(s*g); q=B&(abs(u)<w)&(v>-9.3)&(v<-.9)&(abs(v+7.3)>.8); h,e=np.histogram(u[q],np.arange(-w,w+.02,.05)); hh=np.convolve(h,np.ones(26),'same'); c=e[hh.argmax()]+.025
  k=q&(abs(u-c)<.85); lo,hi=np.percentile(u[k],[4,96]); return x0+(lo+hi)/2,hi-lo,g,int(k.sum())
W=[-1698.8+9.6*k for k in range(12)]; E=[-1554.2+9.6*k for k in range(12)]
for nm,L,s0 in (('west',W,1),('east',E,1)):
  o=[(bar(t,s0*(-1)**k)) for k,t in enumerate(L)]; m=np.array([b[0] for b in o]); A=np.polyfit(range(len(m)),m,1); e=m-np.polyval(A,range(len(m)))
  print(nm,'panel %.3f first %.2f'%tuple(A),'nodes %.2f .. %.2f'%(A[1]-A[0]/2,A[1]+A[0]*(len(m)-.5)),'slope',np.round(np.median([b[2] for b in o]),2),'bar along x',np.round(np.median([b[1] for b in o]),2)); print('  ',np.round(m,2).tolist(),'off',np.round(e,2).tolist(),[round(b[2],2) for b in o])
print('middle',[ (t,s,np.round(bar(t,s),2).tolist()) for t,s in ((-1583.5,1),(-1573.8,-1),(-1573.8,1),(-1564,-1))])
for nm,l,h in (('all',-1690,-1595),('E',-1550,-1465)):
  k=(x>l)&(x<h); 
  print(nm,'v peaks |y|11-12.2',pk(v[k&(a>11)&(a<12.2)],-12.5,2,.05,.02)); print('  |y| at v -10.3..-11.4',pk(a[k&(v<-10.5)&(v>-11.35)],10.4,12.8,.05,.06),' at .2-1.2',pk(a[k&(v<1.1)&(v>.3)],10,12.8,.05,.06),' top 1.2-1.35',np.round(np.percentile(a[k&(v>1.15)&(v<1.4)&(a>10)&(a<13)],[2,98]),2),' slab edge -.2..+.2',np.round(np.percentile(a[k&(v>-.25)&(v<.25)&(a<13)],[99.5]),2),' web -8..-2',pk(a[k&(v<-2)&(v>-6)&(a>10)],10.4,12.8,.05,.06)); print('  bottom flange v -11.6..-11.4 |y|',np.round(np.percentile(a[k&(v<-11.4)&(v>-11.7)&(a>10)&(a<13)],[2,98]),2),' top of bottom chord |y|',np.round(np.percentile(a[k&(abs(v+10.37)<.08)&(a>10)&(a<13)],[2,98]),2), 'lower road |y| reach', np.round(np.percentile(a[k&(abs(v+7.95)<.2)&(a<11)],[95,99]),2))
for sg in (1,-1):
  for l,h in ((-1712,-1704),(-1470,-1430)):
    k=(x>l)&(x<h)&(y*sg>10.9)&(y*sg<12.2); print('ends',sg,(l,h),'top chord x',np.round(np.percentile(x[k&(v>1)&(v<1.45)],[1,99]),2),'bottom chord x',np.round(np.percentile(x[k&(abs(v+10.35)<.1)],[1,99]),2) )

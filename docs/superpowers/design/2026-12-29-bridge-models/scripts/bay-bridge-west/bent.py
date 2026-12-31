"""The steel tower under the land trusses (piers A and B): legs, footings, bracing."""
import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from sb import *
x,y,z=sl(-1596,-1550); a=abs(y)
def pc(v,p=(1,50,99)): return np.round(np.percentile(v,p),2).tolist() if len(v)>12 else None
for n,c in (('A',-1588.4),('B',-1559.2)):
  dx=x-c; L=(abs(dx)<1.4)&(a>10.4)&(a<12.6)
  for l,h in ((13,17),(17,23),(26,31),(32,37)):
    for sg in (1,-1):
      q=L&(z>l)&(z<h)&(y*sg>0); o=q&(a>11.85); print(n,(l,h),sg,'outer face |y|',pc(a[q&(abs(dx)<.6)&(a>11.6)],(50,)),'x of outer face',pc(x[o],(2,98)),'side faces x',pk(x[q&(a<11.75)&(a>11)],c-1.4,c+1.4,.1,.15,8),'inner |y| reach',pc(a[q&(abs(abs(dx)-.85)<.25)],(2,)))
  print(n,'ledges by z (|dx|<2.6, |y| 9.5-15)',pk(z[(abs(dx)<2.6)&(a>9.5)&(a<15)],4,14,.1,.03))
  for zz in (7.6,8.4,9.65,10.0,10.9,11.8):
    q=(abs(z-zz)<.12)&(abs(dx)<3)&(a>8.5)&(a<15); print('   level',zz,q.sum(),'x',pc(x[q],(2,98)),'|y|',pc(a[q],(2,98)))
  for sg in (1,-1): q=(abs(dx)<3)&(y*sg>9)&(y*sg<15)&(z<7.4)&(z>5.9); print('   footing sides',sg,'x',pk(x[q],c-3,c+3,.1,.1,8),'|y|',pk(a[q],9,15,.1,.1,8))
  # the cross face: a strut near the feet and two bars up to a node near z 23
  q=(abs(dx)<1.2)&(a<9.8)&(z>8)&(z<40); print(n,'cross face strut z by y',[(yy,pk(z[q&(abs(y-yy)<1)],8.5,11.2,.1,.12,5)) for yy in (-7,-3,0,3,7)],'x',pc(x[q&(z<11)],(3,97)))
  for sg in (1,-1):
    k=q&(y*sg>.8)&(z>11.2)&(z<26); 
    if k.sum()>30:
      u,w=a[k],z[k]; A=np.polyfit(u,w,1)
      for _ in range(20): e=w-np.polyval(A,u); g=abs(e)<max(.9,np.percentile(abs(e),60)); A=np.polyfit(u[g],w[g],1)
      e=(w-np.polyval(A,u))/np.hypot(1,A[0]); print('   bar',sg,k.sum(),'z=%.3f|y|+%.2f'%tuple(A),'thick',pc(e[g],(3,97)),'at |y|=0 %.2f, |y|=11 %.2f'%(A[1],np.polyval(A,11)),'x',pc(x[k][g],(3,97)),'|y| range',pc(u[g],(1,99)),'z',pc(w[g],(1,99)))
  q=(abs(dx)<1.2)&(a<9.8)&(z>24)&(z<41); print('   over the node: z',pk(z[q],24,41,.3,.05,5))
# long faces: an X between the legs
q=(x>-1587)&(x<-1560.6)&(a>10.9)&(a<12.3)&(z>21)&(z<38.2); X,Z=x[q],z[q]
for s,c in ((1,30.4),(-1,30.4)):
  A=np.array([s*.47,c]); u=X+1573.85
  for w in (1.2,1,.8,.7,.6,.6,.6): e=Z-np.polyval(A,u); g=(abs(e)<w)&(abs(u)>1.5); A=np.polyfit(u[g],Z[g],1)
  e=(Z-np.polyval(A,u))/np.hypot(1,A[0]); g=abs(e)<.75; t=np.histogram(e[g],np.arange(-.75,.76,.05)); print('long face bar',s,'z=%.3f(x+1573.85)+%.2f'%tuple(A),'n',g.sum(),'spread',pc(e[g],(4,96)),'at legs x -1588.4: %.2f, -1559.2: %.2f'%(np.polyval(A,-14.55),np.polyval(A,14.65)))
print('|y| of the X',pk(a[q],10.8,12.4,.05,.08)); print('truss bottom over legs: z',pk(z[(abs(x+1588.4)<1)&(a>11.6)&(a<12.4)],36,41,.1,.05),pk(z[(abs(x+1559.2)<1)&(a>11.6)&(a<12.4)],36,42,.1,.05))

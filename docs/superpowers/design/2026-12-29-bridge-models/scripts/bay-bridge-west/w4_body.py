"""The central anchorage by tier: corner pylons and the set-back middles, the shrouds, the base."""
import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from sb import *
x,y,z=sl(-45,45); a=abs(y); b=abs(x)
def face(v,lo,hi,mn=12):
  v=v[(v>lo)&(v<hi)]
  if len(v)<mn: return '-'
  h,e=np.histogram(v,np.arange(lo,hi+.05,.05)); h2=np.convolve(h,np.ones(3),'same'); c=e[h2.argmax()]+.025; k=abs(v-c)<.11; return '%.2f(%d)'%(np.median(v[k]),k.sum())
for l,h in ((7.8,12),(12,20.5),(21.2,26.6),(27.4,30.4),(31,40),(40,50),(50,62.5),(63.3,67.4),(68,70.2),(70.7,72.2),(72.9,78.5),(80,84)):
  q=(z>l)&(z<h); print((l,h),'side |y|: middle',face(a[q&(b<20)],10.3,14.6),'corner',face(a[q&(b>23.5)&(b<27.3)],10.3,14.6),'| end |x|: |y|>8',face(b[q&(a>8)&(a<12)],23,31),'|y|<4.5',face(b[q&(a<4.5)],22,31,6),'n',(q&(a<4.5)&(b>22)).sum())
  if l>21 and l<68: q&=(a>11)&(a<13.6); lo=np.array([np.median(a[q&(abs(b-t)<.25)]) if (q&(abs(b-t)<.25)).sum()>8 else np.nan for t in np.arange(18,28.1,.5)]); print('     side |y| by |x| 18..28 step .5',np.round(lo,2).tolist())
print('LEDGES side middle',pk(z[(b<20)&(a>10.6)&(a<14.4)],7,90,.1,.004,60)); print('LEDGES side corner',pk(z[(b>23.6)&(b<28)&(a>10.6)&(a<14)],7,90,.1,.01,30)); print('LEDGES ends',pk(z[(b>24)&(b<31)&(a<11)],7,79,.1,.01,25))
print('SHROUDS: top by x'); 
for t in list(range(-32,-20))+list(np.arange(-20,21,2.5))+list(range(21,33)):
  q=(abs(x-t)<.35)&(a>9.6)&(a<10.6)&(z>80.6)&(z<86.5); w=(abs(x-t)<.35)&(z>82)&(z<84.3)&(a>8)&(a<12.4); print('  x%.1f z %s'%(t,round(float(np.percentile(z[q],85)),2) if q.sum()>8 else None),'|y|',np.round(np.percentile(a[w],[4,96]),2).tolist() if w.sum()>10 else None,end=' ;')
print(); q=(z>81)&(z<84)&(b<22); print('shroud faces |y|',pk(a[q],8.5,12,.05,.05)); q=(z>80.3)&(z<83.5)&(a>9)&(a<11.4); print('shroud ends |x|',pk(b[q],21,28,.1,.05)); q=(z>76)&(z<79)&(b<22)&(a>10); print('side plate under the shrouds |y|',pk(a[q],10,12.5,.05,.1))
q=(a<9)&(b<30)&(z>70)&(z<73.5); print('lower road inside: n',q.sum()); q=(z>73)&(z<78.8)&(a<9)&(b>20)&(b<30); print('end frames |x| z73-78.8 |y|<9',pk(b[q],20,30,.1,.06))
print('BASE'); q=(z>5.5)&(z<8); 
for t in range(0,37,3): k=q&(abs(b-t)<.4); print('  |x|',t,'|y| reach',np.round(np.percentile(a[k&(a<23.5)],99),2) if k.sum()>10 else None,end=';')
print(); 
for t in (30,31,32,33,34,35,35.5): k=q&(abs(b-t)<.25)&(y>0); print('  |x|',t,'y reach',np.round(np.percentile(y[k],98),2),end=';')
print(); print(' slope over |y|',[(d,round(float(np.median(z[q&(b<25)&(y>0)&(abs(y-d)<.3)])),2)) for d in range(14,22)],' over |x|',[(d,round(float(np.median(z[q&(a<14)&(abs(b-d)<.3)])),2)) for d in range(30,36)]); print(' wall',pk(a[(z>.6)&(z<5.4)&(b<25)&(y>0)],19,24,.1,.05),pk(b[(z>.6)&(z<5.4)&(a<14)],33,38,.1,.05))

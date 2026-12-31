"""Panel points of every truss from its diagonals (x of each one's middle line at mid-depth), and the
suspenders' groups at both ends of every span."""
import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from sb import *
r=np.load(OUT+'/road.npz'); road=lambda t:np.interp(t,r['x'],r['up'])
MID=-5.15
def diag(x,v,x0,s,half,w):
  """x at MID of the diagonal near x0 with slope sign s (v rises with x when +): bar's middle and width."""
  g=s*9.15/half                      # dv/dx
  u=(x-x0)-(v-MID)/g; q=(abs(u)<w)&(v>-8.4)&(v<-2.2)&(abs(v+7.4)>.75)   # leave out the lower road's barrier and kerb
  if q.sum()<25: return None
  h,e=np.histogram(u[q],np.arange(-w,w+.05,.1)); hh=np.convolve(h,np.ones(10),'same'); c=e[hh.argmax()]+.05
  k=q&(abs(u-c)<.75); m=u[k]; 
  if k.sum()<20: return None
  lo,hi=np.percentile(m,[4,96]); return x0+(lo+hi)/2,hi-lo,int(k.sum())
def span(n,lo,hi,first,P,band,up0,depth=9.15):
  """first: x of the first diagonal's middle, up0: it rises (+1) or falls (-1)."""
  o=[]; k=0; t=first
  while t<hi:
    x,y,z=sl(t-9,t+9); a=abs(y); q=(a>band[0])&(a<band[1]); g=diag(x[q],(z-road(x))[q],t,up0*(-1)**k,P*9.15/depth,1.6)
    if g: o.append((k,*g))
    k+=1; t=first+P*k
  o=np.array(o); A=np.polyfit(o[:,0],o[:,1],1)
  for _ in range(6):
    e=o[:,1]-np.polyval(A,o[:,0]); w=abs(e)<max(.2,2.5*np.median(abs(e))); A=np.polyfit(o[w,0],o[w,1],1)
  e=o[:,1]-np.polyval(A,o[:,0]); print(f'{n}: panel {A[0]:.4f}, first middle {A[1]:.2f}, {w.sum()} of {len(o)} diagonals (of {k}), rms {e[w].std():.3f}, bar width along x {np.median(o[:,2]):.2f}')
  nodes=A[1]-A[0]/2+A[0]*np.arange(k+1); kind=['L' if (i%2==0)==(up0>0) else 'H' for i in range(k+1)]
  print('   nodes',' '.join(f'{a:.2f}{b}' for a,b in zip(nodes[:4],kind)),'...',' '.join(f'{a:.2f}{b}' for a,b in zip(nodes[-4:],kind[-4:])),'n',len(nodes)); return A,nodes,kind,o
B=(9.45,10.7)
# first middles: from the drawn ends (first high node 11.8 from a tower: its first diagonal rises from the leg)
S=(('W1-W2',-1437,-1086,-1432.6,9.24,B,1),('W2-W3',-1081,-382,-1076.6,9.203,B,1),('W3-W4',-377,-30,-372.4,9.24,B,1),('W4-W5',30,376,30.5,9.24,B,1),('W5-W6',382,1080,386.5,9.201,B,1),('W6-YBI',1086,1436,1090.6,9.24,B,1))
res={}
for a in S: res[a[0]]=span(*a)
res['land']=span('land',-1703,-1446,-1699,9.62,(10.85,12.25),1,11.6)
for n in res: print(n,'middles off the fit:',np.round(res[n][3][:,1]-np.polyval(res[n][0],res[n][3][:,0]),2).tolist())
np.savez(OUT+'/nodes.npz',**{k:v[1] for k,v in res.items()})
print('SUSPENDERS: groups near each end: x of the pair middle, its height range over the road')
for n,lo,hi in (('W1',-1444,-1395),('W2',-1125,-1040),('W3',-420,-338),('W4 west',-75,-20),('W4 east',20,75),('W5',338,420),('W6',1040,1126),('YBI',1395,1447)):
  x,y,z=sl(lo,hi); a=abs(y); v=z-road(x); q=(a>9.35)&(a<10.8)&(v>1.35)&(v<(9 if 'W4' not in n and n not in('W1','YBI') else 1.95)); h,e=np.histogram(x[q],np.arange(lo,hi,.2)); m=np.median(h[h>0]) if (h>0).any() else 0
  print(n,[(round(float(c+.1),1),int(k)) for c,k in zip(e,h) if k>max(6,3*m)])

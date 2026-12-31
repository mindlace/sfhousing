"""Is there a rope group at every panel point? Points between the kerb and the cable within 0.6 of
each node (nodes.py), against as wide a strip halfway between nodes."""
import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from sb import *
r=np.load(OUT+'/road.npz'); road=lambda t:np.interp(t,r['x'],r['up']); N=np.load(OUT+'/nodes.npz')
CAB={'W1-W2':(6.131e-4,-1454.1,56.21),'W2-W3':(5.714e-4,-748.4,75.92),'W3-W4':(6.122e-4,-35.8,81.51),'W4-W5':(6.088e-4,34.8,81.51),'W5-W6':(5.729e-4,748.5,75.72),'W6-YBI':(6.163e-4,1452.5,56.37)}
for n,(A,c,b) in CAB.items():
  out=[]; off=[]
  for k,t in enumerate(N[n]):
    x,y,z=sl(t-5.4,t+5.4); a=abs(y); lo=road(x)+1.25; hi=A*(x-c)**2+b-1.55; q=(a>9.3)&(a<10.8)&(z>lo)&(z<hi)
    o=[int((q&(abs(x-t)<.6)&(y*s>0)).sum()) for s in (1,-1)]; m=int((q&(abs(abs(x-t)-3.2)<.3)).sum()); g=float(A*(t-c)**2+b-1.55-road(t)-1.25)
    if q[abs(x-t)<.6].any(): off.append(np.median(x[q&(abs(x-t)<.6)])-t)
    out.append((k,round(float(t),1),round(g,1),*o,m))
  print(n,'nodes',len(out),'median x off node %.2f'%np.median(off)); print('  k,x,seen height,+Y,-Y,between: first',out[:4],'last',out[-4:]); w=[o for o in out[1:-1] if o[2]>1 and (min(o[3:5])<=o[5]/2+2)]; print('  weak (over 1 m to see):',w); print('  under 1 m to see: k',[o[0] for o in out if o[2]<1])

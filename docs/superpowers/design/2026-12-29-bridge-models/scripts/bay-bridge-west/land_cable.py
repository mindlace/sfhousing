"""The main cables from pier W1 down to the San Francisco anchorage: top line, place across."""
import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from sb import *
from scipy.optimize import least_squares
x,y,z=sl(-1700,-1430); best=lambda t:13.25+(t+1693)*.154+(t+1693)*(t+1450)*2.0e-5   # a first line
al=[]
for sg in (1,-1):
  q=(abs(y*sg-10.06)<.75); X,Y,Z=x[q],y[q]*sg,z[q]; A=np.array([2e-5,.21,0]); 
  f0=lambda t:best(t); k=abs(Z-f0(X))<1.8; k&=(X>-1692)&(X<-1444)
  # robust quadratic by a narrowing band
  P=np.polyfit(X[k],Z[k],1)
  # start from two sure pieces
  s1=(X>-1690)&(X<-1600)&(Z>12)&(Z<30); s2=(X>-1575)&(X<-1562)&(Z>30)&(Z<35)
  b=np.polyfit(X[s1|s2],Z[s1|s2],1)
  for it in range(30):
    r=Z-np.polyval(b,X); w=max(.35,2.2-it*.12); k=(abs(r)<w)&(X>-1691)&(X<-1446); b=np.polyfit(X[k],Z[k],2 if it>6 else 1)
  print('side',sg,'n',k.sum(),'quad',b)
  o=[]
  for t in np.arange(-1690,-1444,5.):
    c=k&(abs(X-t)<2.5)
    if c.sum()<12: continue
    v=Z[c]-np.polyval(b,X[c]); top=np.percentile(v,80); o.append((t,np.polyval(b,t)+top,np.median(Y[c]),c.sum(),np.percentile(Y[c],2),np.percentile(Y[c],98)))
  o=np.array(o); al.append(np.c_[np.full(len(o),sg),o])
al=np.vstack(al)
for deg in (1,2,3):
  Q=np.polyfit(al[:,1]+1570,al[:,2],deg); r=al[:,2]-np.polyval(Q,al[:,1]+1570); print('top line deg',deg,'in (X+1570)',Q,'rms %.3f max %.2f'%(r.std(),abs(r).max()))
for sg in (1,-1):
  k=al[:,0]==sg; print(sg,'Y median %.3f'%np.median(al[k,3]),'by X',[(int(a),round(b,2),round(c,2),int(n)) for a,b,c,n in al[k][:,[1,2,3,4]][::3]])
print('stations seen',sorted(set(al[:,1].astype(int))))
Q=np.polyfit(al[:,1]+1570,al[:,2],2)
print('table: X, top',[(t,round(float(np.polyval(Q,t+1570)),2)) for t in (-1693,-1680,-1660,-1640,-1620,-1600,-1580,-1560,-1540,-1520,-1500,-1480,-1460,-1450,-1445,-1443)])
rr=np.load(OUT+'/road.npz'); road=lambda t:np.interp(t,rr['x'],rr['up']); t=np.arange(-1700,-1440,.5); c=np.polyval(Q,t+1570)-.37
print('centre meets: upper road X %.1f, lower road X %.1f, bottom chord -10.9 X %.1f'%tuple(t[np.argmin(abs(c-road(t)+d))] for d in (0,8.05,10.9)))
# near W1: saddle
print('SADDLE at W1, |y| within .3 of 10.06: top by X')
for sg in (1,-1):
  o=[]
  for t in np.arange(-1452,-1428,.75):
    q=(abs(x-t)<.375)&(abs(y*sg-10.06)<.3)&(z>50)&(z<56.95); v=z[q]; w=(abs(x-t)<.375)&(abs(y*sg-10.06)<1.5)&(z>max(55.45,np.percentile(v,60)-.35) if len(v) else False)&(z<56.9)
    if len(v)>5: o.append((round(float(t),2),round(float(np.median(v[v>np.percentile(v,50)])),2),*(np.round(np.percentile(y[w]*sg,[4,96]),2).tolist() if w.sum()>8 else [])))
  print(sg,*o,sep='\n  ')

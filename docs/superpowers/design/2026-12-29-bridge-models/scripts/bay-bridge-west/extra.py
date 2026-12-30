import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from bb import *
d=np.load(D+'/lev.npz'); x,y,v=(d[k].astype(float) for k in'xyv')
k=(x>-1430)&(x<1430)
# outside the truss, -13..+1.5 rel to road
q=k&(abs(y)>11.35)&(abs(y)<13.9)&(v>-12.5)&(v<3)
for s in(1,-1):
  h,e=np.histogram(x[q&(y*s>0)],np.arange(-1430,1431,10)); b=[(int(e[i]),int(h[i])) for i in np.flatnonzero(h>250)]; print('outside side',s,b)
q=k&(v<-10.45)&(v>-13)&(abs(y)<14); h,e=np.histogram(x[q],np.arange(-1430,1431,10)); print('below chord',[(int(e[i]),int(h[i])) for i in np.flatnonzero(h>250)])
i=(C!=7)&(X>-1430)&(X<1430)&(np.abs(Y)>14)&(Z>18); h,e=np.histogram(X[i],np.arange(-1430,1431,20)); print('aside |Y|>14, z>18',[(int(e[j]),int(h[j])) for j in np.flatnonzero(h>150)])
i=(C!=7)&(np.abs(Y)<9)&(X>-1430)&(X<1430); 
rd=np.load(D+'/road.npz'); g=np.isfinite(rd['up']); vv=Z[i]-np.interp(X[i],rd['x'][g],rd['up'][g]); xx=X[i]; yy=Y[i]
t=(vv>5)&(vv<14); h,e=np.histogram(xx[t],np.arange(-1430,1431,2)); print('gantries over road',[(int(e[j]),int(h[j]),round(float(np.median(vv[t&(xx>=e[j])&(xx<e[j]+2)])),1)) for j in np.flatnonzero(h>60)])
# light poles: |y| 9..11, v 8..13
i=(C!=7)&(np.abs(Y)>7)&(np.abs(Y)<11.5)&(X>-1430)&(X<1430); vv=Z[i]-np.interp(X[i],rd['x'][g],rd['up'][g]); 
for s in(1,-1):
  t=(vv>10.2)&(vv<13)&(Y[i]*s>0)&(np.abs(Y[i])<9.2); xx=X[i][t]; h,e=np.histogram(xx,np.arange(-1430,1431,1)); p=[int(e[j]) for j in np.flatnonzero(h>=6)]; print('pole arms',s,len(p),p[:40],'height',np.median(vv[t]) if t.any() else 0)
# class use
for c in np.unique(C): print('class',c,(C==c).sum())
i=(np.abs(Y)<30)&(X>-1430)&(X<1430)&(C==9); print('water z',np.percentile(Z[i],[5,50,95]))
# barges
i=(C!=7)&(C!=9)&(Z>.8)&(Z<14)&(np.abs(Y)>30)&(X>-1050)&(X<1380); h,e=np.histogram(X[i],np.arange(-1050,1381,10)); print('on water',[(int(e[j]),int(h[j])) for j in np.flatnonzero(h>100)])

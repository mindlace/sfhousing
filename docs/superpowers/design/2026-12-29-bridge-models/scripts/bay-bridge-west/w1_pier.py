"""Pier W1 by height: main block, the wider low wings, ledges, what stands between the shafts."""
import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from sb import *
x,y,z=sl(-1452,-1428); a=abs(y)
T=((4.6,6),(6.4,10.7),(11.2,13.7),(14.2,20),(20,30),(30,39.5),(42,46.2),(46.8,52),(52,55.8),(56.2,57.1))
def med(v): return '%.2f(%d)'%(np.median(v),len(v)) if len(v)>8 else '-'
def face(v,lo,hi,b=.1):
  """The strongest place in [lo,hi]: median within .12 of the histogram's peak."""
  v=v[(v>lo)&(v<hi)]
  if len(v)<12: return '-'
  h,e=np.histogram(v,np.arange(lo,hi+b,b)); h2=h[:-1]+h[1:]; c=e[h2.argmax()+1]; k=abs(v-c)<.13; return '%.2f(%d)'%(np.median(v[k]),k.sum())
print('main block: X west, X east (|y| 11.5-14.8 off the corner); |Y| + and -')
for l,h in T:
  q=(z>l)&(z<h); m=q&(a>14.15 if h<41 else (a>11.8))&(a<15.9)
  print((l,h),'Xw',face(x[m],-1446.4,-1443.2),'Xe',face(x[m],-1438,-1434.8),'Y+',face(y[q&(x>-1443.5)&(x<-1437.2)],13.8,16.6),'Y-',face(-y[q&(x>-1443.5)&(x<-1437.2)],13.8,16.6),
   '| wings Xw',face(x[q&(a<13)&(a>8)],-1449,-1445),'Xe',face(x[q&(a<13)&(a>7.4)],-1436.2,-1433),'Y+ e',face(y[q&(x>-1436.2)&(x<-1434.9)],11,15.2),'Y- e',face(-y[q&(x>-1436.2)&(x<-1434.9)],11,15.2),'Y+ w',face(y[q&(x<-1444.9)&(x>-1446.2)],11,15.2),'Y- w',face(-y[q&(x<-1444.9)&(x>-1446.2)],11,15.2))
for nm,q in (('main |y|14-15.8',(a>14)&(a<15.8)&(x>-1444.5)&(x<-1436)),('wing e',(a>8)&(a<13.2)&(x>-1436.2)&(x<-1433.8)),('wing w',(a>12.2)&(a<14)&(x>-1447)&(x<-1444.6)),('top |y|11.6-14',(a>11.6)&(a<14)&(x>-1443.8)&(x<-1437)),('east side low |y|<8',(a<8)&(x>-1437)&(x<-1430)&(z<52))): print('LEDGES',nm,pk(z[q],3,64,.1,.02))
print('inner edge of the east face, |y| 1st pct by z',[(l,round(float(np.percentile(a[(abs(x+1434.8)<.35)&(z>l)&(z<l+4)&(a<12)],2)),2) if ((abs(x+1434.8)<.35)&(z>l)&(z<l+4)&(a<12)).sum()>20 else None) for l in range(6,40,4)])
q=(a<6)&(z>5)&(z<41)&(x>-1446)&(x<-1435); print('between the shafts z<41, |y|<6:',q.sum(),'X',pk(x[q],-1446,-1435,.2,.05,4),'z',pk(z[q],5,41,1,.05,4))
q=(a<8.5)&(z>41)&(z<52.6)&(x>-1446)&(x<-1430); print('z 41-52.6 |y|<8.5: X',pk(x[q],-1446,-1430,.2,.05,8)); print('   z',pk(z[q],41,52.6,.2,.04,8))
for l,h in ((42,46.2),(46.8,52),(52,55.8),(56.2,57.1)):
  q=(z>l)&(z<h)&(x>-1443.8)&(x<-1437)&(a>10.6)&(a<13); print('inner faces of the top blocks',(l,h),pk(a[q],10.6,13,.1,.1))
q=(z>57)&(z<57.4)&(a>10.5); print('top z',np.median(z[q]),'X',np.round(np.percentile(x[q],[1,99]),2),'|Y|',np.round(np.percentile(a[q],[1,99]),2))
q=(z>55.9)&(z<56.1)&(a>11.9)&(x>-1445)&(x<-1436); print('ledge 56 X',np.round(np.percentile(x[q],[1,99]),2),np.round(np.percentile(a[q],[1,99]),2)); 
for zz,w in ((46.5,.15),(13.95,.15),(10.95,.15),(6.15,.2)):
  q=(abs(z-zz)<w)&(a>13.4)&(x>-1450)&(x<-1431)&(a<18); print('ledge',zz,q.sum(),'X',np.round(np.percentile(x[q],[1,99]),2),'|Y|',np.round(np.percentile(a[q],[1,99]),2))
q=(z>59)&(a<14); print('arched frame over the road: z levels',pk(z[q],59,64,.1,.06),'X',np.round(np.percentile(x[q],[2,98]),2))
print('ground',[(yy,round(float(np.percentile(z[(abs(y-yy)<1)&(z<6)],20)),2)) for yy in (-22,-18,18,22)])

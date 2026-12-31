"""Yerba Buena: the saddle's cover over the walk, the anchorage's faces, ledges and walls."""
import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from sb import *
x,y,z=sl(1424,1500); a=abs(y)
print('road |y|<6'); xs=np.arange(1426,1500,6.)
road=lambda t:np.interp(t,xs,R); R=[np.median(z[(abs(x-t)<1)&(a<6)&(z>50)&(z<56)]) for t in xs]; print([(int(t),round(r,2)) for t,r in zip(xs,R)])
print('SADDLE top line, |y| within .35 of 10.06, by X: z top (90th), side extent of points > road+.8')
for sg in (1,-1):
  o=[]
  for t in np.arange(1438,1453,.5):
    q=(abs(x-t)<.25)&(abs(y*sg-10.06)<1.6)&(z>road(t)+.45)&(z<58); c=q&(abs(y*sg-10.06)<.3)
    v=z[c]; m=np.median(v[v>np.percentile(v,40)]) if len(v)>5 else np.nan
    o.append((float(t),round(float(m),2),len(v),*(np.round(np.percentile(y[q]*sg,[3,97]),2).tolist() if q.sum()>10 else [])))
  print(sg,*o,sep='\n  ')
for l,h in ((54.2,54.6),(54.8,55.4),(55.4,56),(56,56.6),(56.6,57.4)):
  for sg in (1,-1):
    q=(x>1444.8)&(x<1446.4)&(z>l)&(z<h)&(abs(y*sg-10.06)<1.6); print('cover width z',l,h,sg,q.sum(),np.round(np.percentile(y[q]*sg,[2,98]),2) if q.sum()>10 else '')
print('SIDES |y| peaks by X and z')
for x0,x1 in ((1438.5,1448),(1450,1460.5),(1463,1475)):
  for l,h in ((28,41),(43.2,45.6),(46.8,48),(49,54)):
    for sg in (1,-1):
      q=(x>x0)&(x<x1)&(z>l)&(z<h)&(y*sg>12.8)&(y*sg<18); print((x0,x1),(l,h),sg,pk(y[q]*sg,12.8,18,.1,.12))
print('FRONT face x peaks')
for y0,y1 in ((0,8),(9,11.4),(11.6,14)):
  for l,h in ((26,30),(30,34),(34,38),(38,41.5),(43,46),(49,54)):
    q=(a>y0)&(a<y1)&(z>l)&(z<h)&(x>1428)&(x<1442); print((y0,y1),(l,h),pk(x[q],1428,1442,.2,.1))
def line(q,fz=True):
  A=np.polyfit(z[q],x[q],1)
  for _ in range(20):
    r=x[q]-np.polyval(A,z[q]); k=abs(r)<max(.15,np.percentile(abs(r),50)); A=np.polyfit(z[q][k],x[q][k],1)
  return A,k.sum(),r[k].std()
for y0,y1,l,h,p,w in ((11.6,14,28,41.5,1433.5,2),(14.1,15.6,28,42.3,1436.6,1.2),(11.6,13.8,43,54.5,1437.8,.5),(9,11.5,36,42,1434.5,1.6),(3,9,44,52,1438.2,1)):
  q=(a>y0)&(a<y1)&(z>l)&(z<h)&(abs(x-p-(z-(l+h)/2)*(.25 if h<43 else 0))<w); 
  if q.sum()>20: A,n,s=line(q); print('front line',(y0,y1),(l,h),'x=%.4f z + %.2f'%tuple(A),'x at ends %.2f %.2f'%(np.polyval(A,l),np.polyval(A,h)),n,round(s,3))
for nm,q in (('|y|11.6-14 x1433-1437.6',(a>11.6)&(a<14)&(x>1433)&(x<1437.6)),('|y| 14.2-15.4 x1437-1461',(a>14.15)&(a<15.4)&(x>1437)&(x<1461)),('|y| 11.8-14 x1439-1447',(a>11.8)&(a<14)&(x>1439)&(x<1447)),('|y|<8 x 1433-1438',(a<8)&(x>1433)&(x<1438)),('|y| 14.6-16 x1463-1475',(a>14.6)&(a<16)&(x>1463)&(x<1475))): print('LEDGES',nm,pk(z[q],22,58,.1,.02))
print('wall top along X, |y|12.2-13.6'); print([(int(t),round(float(np.median(z[(abs(x-t)<.6)&(a>12.2)&(a<13.6)&(z>54)&(z<56)])),2)) for t in range(1439,1477,3)])
for sg in (1,-1):
  q=(y*sg>11)&(z>54.75)&(z<55.7)&(x>1439)&(x<1447); print('wall top Y',sg,np.round(np.percentile(y[q]*sg,[1,99]),2)); q=(y*sg>13)&(y*sg<18)&(z>54.3)&(z<55.3)&(x>1463)&(x<1475); print('wide part top Y',sg,np.round(np.percentile(y[q]*sg,[1,99]),2),q.sum())
q=(a>12)&(a<13.8)&(z>54.2)&(z<55.5); print('wall ends X',np.percentile(x[q],[.2,99.8])); q=(a>14.8)&(a<16)&(z>46)&(z<54.5); print('step face X',pk(x[q],1455,1485,.1,.1))
print('ground outside |y| 16.5-19 by X',[(t,[round(float(np.percentile(z[(abs(x-t)<1.5)&(y*s>16.8)&(y*s<19)],5)),1) for s in (1,-1)]) for t in range(1430,1484,6)])
f,ax=plt.subplots(1,2,figsize=(18,8)); q=abs(a-10.06)<.9; den(ax[0],x[q],z[q],(1432,1454),(52.5,58.5),.05); q=(x>1444.8)&(x<1446.4); den(ax[1],y[q],z[q],(7,13),(52.5,58.5),.05)
for b in ax: ticks(b,1,.5)
plt.tight_layout(); plt.savefig(OUT+'/yb2.png',dpi=60)

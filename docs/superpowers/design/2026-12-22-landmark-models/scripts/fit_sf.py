import numpy as np, json
P=np.load('/tmp/w/salesforce.npy').astype(float);P[:,2]-=4.3
Z=[10,60,120,140,160,180,200,220,240,250,260,270,280,290,300,310,318,325]
def prof(cx,cy,z,h=3):
    q=P[(P[:,2]>=z-h/2)&(P[:,2]<z+h/2)];x,y=q[:,0]-cx,q[:,1]-cy;r=np.hypot(x,y);a=np.degrees(np.arctan2(y,x))
    out=[]
    for b in np.arange(0,45.1,7.5):
        rs=[]
        for k in range(4):
            for s in ((1,-1) if 0<b<45 else (1,)):
                t=k*90+s*b;m=(abs((a-t+180)%360-180)<1.5)&(r>11)&(r<34)
                if m.sum()<5: rs.append(np.nan);continue
                hh,e=np.histogram(r[m],np.arange(11,34,.2));rs.append(e[hh.argmax()]+.1)
        out.append((np.nanmedian(rs),np.nanmax(rs)-np.nanmin(rs)))
    return out
for cy in (-2.8,-2.95,-3.1):
  for cx in(-1.4,-1.25,-1.1): print(cx,cy,round(np.mean([s for z in Z[1:13] for _,s in prof(cx,cy,z)]),3))
import sys
cx,cy=-1.25,-2.95
for z in Z: print([z]+[round(float(r),1) for r,_ in prof(cx,cy,z)])

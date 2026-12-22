import numpy as np, matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
P=np.load('sutro.npy');P[:,2]-=254.2
fig,ax=plt.subplots(3,6,figsize=(24,12))
legs0=[(-26,4.5),(9.3,24.5),(9.3,-15.5)]
for r,(cx,cy) in enumerate(legs0):
  for c,z in enumerate([44,72,100,140,158,185]):
    f=(z-44)/(170-44); X=cx+f*((-14-cx) if r==0 else (3.5-cx)); Y=cy+f*(({0:4.5,1:12.5,2:-4}[r])-cy)
    if z==185: X,Y=[(-17,4.5),(4.5,14),(4.5,-5)][r]
    m=(abs(P[:,2]-z)<3.5)&(abs(P[:,0]-X)<6)&(abs(P[:,1]-Y)<6);a=ax[r,c];a.plot(P[m,0],P[m,1],'k.',ms=1.5);a.set_title(f'z{z}');a.set_aspect('equal');a.grid()
plt.tight_layout();plt.savefig('legs.png',dpi=45)
# side view perpendicular to each face
fig,ax=plt.subplots(1,4,figsize=(26,24))
import math
V=[(-26,4.5),(9.3,24.5),(9.3,-15.5)]
C=np.mean(V,0)
for a,(i,j) in zip(ax,[(0,1),(1,2),(2,0)]):
    A=np.array(V[i]);B=np.array(V[j]);d=(B-A)/np.linalg.norm(B-A);n=np.array([-d[1],d[0]]); 
    q=P[:,:2]-C; s=q@d; o=q@n
    if ((A-C)@n)<0: o=-o
    lim=np.interp(P[:,2],[0,170,235,300],[11.5,4.5,8,8])
    m=(P[:,2]>28)&(o>lim-3.5)&(o<lim+6); a.plot(s[m],P[m,2],'k,');a.set_aspect('equal');a.set_yticks(range(30,300,10));a.set_ylim(28,315);a.grid(alpha=.3);a.set_title(f'face {i}{j}')
m=P[:,2]>225; ax[3].plot(P[m,0],P[m,2],'k,');ax[3].plot(P[m,1]+60,P[m,2],'r,');ax[3].set_ylim(225,340);ax[3].grid()
plt.tight_layout();plt.savefig('faces.png',dpi=48)
h,e=np.histogram(P[:,2],np.arange(30,240,1)); print([(int(z),int(c)) for z,c in zip(e,h) if c>1200])

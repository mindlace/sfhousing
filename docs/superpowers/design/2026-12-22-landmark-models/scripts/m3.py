import numpy as np, matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
from numpy import *
P=load('transamerica.npy').astype(float);P[:,2]-=4.65; a=radians(8.9)
x,y=P[:,0]-2,P[:,1]+4;u=x*cos(a)+y*sin(a);v=-x*sin(a)+y*cos(a);z=P[:,2]
fig,ax=plt.subplots(2,3,figsize=(27,17));ax=ax.ravel()
for i,(s,w,t) in enumerate([(v,u,'S'),(-v,u,'N'),(u,v,'W'),(-u,v,'E')]):
    m=(z>-.5)&(z<26)&(s<-19)&(s>-31)&(abs(w)<34); ax[i].scatter(w[m],z[m],c=s[m],s=.2,cmap='turbo');ax[i].set_title(t);ax[i].set_aspect('equal');ax[i].grid()
for i,(l,h) in enumerate([(9,10),(15,16)]):
    m=(z>l)&(z<h)&(abs(u)<34)&(abs(v)<34);ax[4+i].plot(u[m],v[m],'k,');ax[4+i].set_aspect('equal');ax[4+i].grid();ax[4+i].set_title(f'{l}')
plt.tight_layout();plt.savefig('tbase.png',dpi=55)
P=load('sutro.npy').astype(float);P[:,2]-=254.2;z=P[:,2]
print('masts');
for n,(X,Y) in {'0':(-20,4.5),'1':(6.5,20.5),'2':(6.5,-10.8)}.items():
  for b in range(235,340,5):
    m=(z>=b)&(z<b+5)&(hypot(P[:,0]-X,P[:,1]-Y)<4); 
    if m.sum()>3: q=P[m];print(n,b,m.sum(),median(q[:,0]).round(1),median(q[:,1]).round(1),(q[:,0].std()).round(2),end=' ; ')
  print()
print('legs')
G=[(0,-26,4.5),(1,9.3,24.5),(2,9.3,-15.5)]
for b in [36,45,65,75,85,95,105,125,135,145,155,163,176,186,194,206,212,220,225]:
  o=[]
  for i,X0,Y0 in G:
    if b<170: f=(b-36)/(168-36); X=X0+f*([-14.5,3.5,3.5][i]-X0);Y=Y0+f*([4.5,12.5,-4][i]-Y0)
    else: f=(b-170)/60; X=[-14.5,3.5,3.5][i]+f*[-5,3,3][i];Y=[4.5,12.5,-4][i]+f*[0,7,-6][i]
    m=(abs(z-b)<2.5)&(hypot(P[:,0]-X,P[:,1]-Y)<3.2);q=P[m]; o.append((int(m.sum()),*median(q[:,:2],0).round(1),*(percentile(q[:,0],95)-percentile(q[:,0],5),percentile(q[:,1],95)-percentile(q[:,1],5)).__iter__()) if m.sum()>5 else None)
  print(b,[tuple(float(round(t,1)) for t in k) if k else None for k in o])
m=(z>1)&(z<25)&(P[:,0]>17)&(P[:,0]<62)&(P[:,1]>-34)&(P[:,1]<22)
fig,ax=plt.subplots(1,3,figsize=(26,9));s=ax[0].scatter(P[m,0],P[m,1],c=z[m],s=.4,cmap='turbo');plt.colorbar(s,ax=ax[0]);ax[0].set_aspect('equal');ax[0].grid()
for j,(l,h) in enumerate([(236,240),(262,268)]):
  m=(z>l)&(z<h);ax[1+j].plot(P[m,0],P[m,1],'k.',ms=1);ax[1+j].set_xlim(-32,25);ax[1+j].set_ylim(-25,35);ax[1+j].set_aspect('equal');ax[1+j].grid()
plt.tight_layout();plt.savefig('sbase.png',dpi=50)

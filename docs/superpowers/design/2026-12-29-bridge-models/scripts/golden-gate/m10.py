import sys; sys.path.insert(0,'/private/tmp/claude-501/s/805967594008/scratchpad/ggb')
from lib import *
u,v,z,c,*_=load(); T=640.21
rd=np.load(D+'road.npz'); road=lambda q:np.interp(q,rd['u'],rd['z']).round(2)
print('CABLE past S2 / N1')
for nm,qs,a0,s0 in(('S',np.arange(-1088,-992,5.),None,None),('N',np.arange(992,1011,2.),None,None)):
  r=[]
  for q in qs:
    m=(abs(u-q)<.5)&(abs(abs(v)-13.72)<.35); g=(33.9+(q+1091)*(64.5-33.9)/99) if nm=='S' else (66.2+(q-991)*(59.8-66.2)/19)
    m&=abs(z-g)<2.6
    if m.sum()>4: r.append((q,int(m.sum()),[(a,b) for a,b,n in peaks(z[m]-.0,.2,.4,g-3,g+3,.2)]))
  print(nm,r)
m=(u>-1088)&(u<-1000)&(abs(z-(33.9+(u+1091)*(64.5-33.9)/99))<1.0)&(abs(v)>11)&(abs(v)<15); print('|v| of cable there',peaks(abs(v[m]),.1,.4,11,15,.2))
a=m&(abs(abs(v)-13.72)<.3)
p=np.polyfit(u[a],z[a],1); 
for _ in range(10):
  rr=z[a]-np.polyval(p,u[a]); k=(rr>-.6)&(rr<.35); p=np.polyfit(u[a][k],z[a][k],1)
print('S lower cable line',p,'at -1091,-992',np.polyval(p,[-1091,-992]).round(2))
print('\nFENDER')
for th in range(0,360,15):
  a=np.radians(th); cu,cv=np.cos(a),np.sin(a)
  du=u+T; along=du*cu+v*cv; across=-du*cv*-1*-1
  across=-du*cv+v*cu
  q=(abs(across)<1.0)&(along>12)&(along<60)
  t=q&(z>4.1)&(z<4.9); w=q&(z>1)&(z<3.5)&(along>17)
  print(th,'top ring r',np.percentile(along[t],[2,98]).round(1) if t.sum()>5 else None,'z',np.median(z[t]).round(2) if t.sum()>5 else None,'n',int(t.sum()),end=' | ')
t=(abs(u+T)<30)&(z>4.2)&(z<4.8)&(np.hypot(u+T,v)>18.); print('\nfender extents du',np.percentile((u+T)[t],[.2,99.8]).round(2),'v',np.percentile(v[t],[.2,99.8]).round(2),'top',peaks(z[t],.05,.3,4,5,.1))
o=(abs(u+T-22.2)<4)&(abs(v)<7)&(z>6)&(z<20); print('hut on fender',o.sum(),np.percentile((u+T)[o],[2,98]).round(1),np.percentile(v[o],[2,98]).round(1),z[o].max(),peaks(z[o],.1,.3,6,20,.3))
print('\nANCHORAGE S')
m=(u>-1200)&(u<-1105)&(z>24)&(z<34)&(abs(v)<26)
print('top',peaks(z[m],.1,.2,24,34,.2))
for q in range(-1200,-1100,10):
  t=(abs(u-q)<4)&(z>27.3)&(z<27.9)&(abs(v)<28); print(q,'z',np.median(z[t]).round(2),'v',np.percentile(v[t],[1,99]).round(1),end=' | ')
print(); 
for nm,a,b in(('W wall',17,22.6),):
  for q in(-1195,-1180,-1165,-1158,-1150,-1130,-1110):
    for zl in(8,15,22,26.5):
      t=(abs(u-q)<3)&(abs(z-zl)<1.2)&(v>15)&(v<24); print(q,zl,int(t.sum()),np.median(v[t]).round(2) if t.sum()>5 else None,end=' | ')
    print()
t=(v>17)&(v<21.5)&(z>10)&(z<26)&(u>-1210)&(u<-1190); print('S end face u',[ (zz,np.median(u[t&(abs(z-zz)<1.5)]).round(2)) for zz in(12,18,24) if (t&(abs(z-zz)<1.5)).sum()>5])
t=(abs(v)<17)&(z>27.9)&(z<34)&(u>-1112)&(u<-1100); print('ramp by S1',[(q,peaks(z[t&(abs(u-q)<.5)],.1,.4,27.9,34,.2)) for q in(-1110,-1106,-1103)])
print('\nHOUSING N')
for q in range(995,1092,8):
  a=(abs(u-q)<3)&(abs(v)<27)&(z>52)&(z<64); b=(abs(u-q)<3)&(abs(v)<27)&(z>40)&(z<50); e=(abs(u-q)<3)&(abs(v)>19.6)&(abs(v)<22.7)&(z>50)&(z<52.5)
  f=lambda s,m:np.median(v[m&(v*s>17)]).round(2) if (m&(v*s>17)).sum()>15 else None
  print(q,'upper',f(1,a),f(-1,a),'lower',f(1,b),f(-1,b),'ledge',peaks(z[e],.1,.3,50,52.5,.2) if e.sum()>10 else None,'road',road(q))
t=(abs(v)>12.5)&(abs(v)<18.8)&(u>998)&(u<1020); 
for zz in(34,40,50,58,63): 
  k=t&(abs(z-zz)<.6)&(v<0); print('slope face z',zz,peaks(u[k],.2,.5,998,1020,.3))

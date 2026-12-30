import sys; sys.path.insert(0,'/private/tmp/claude-501/s/805967594008/scratchpad/ggb')
from lib import *
u,v,z,c,*_=load(); rd=np.load(D+'road.npz'); road=lambda q:np.interp(q,rd['u'],rd['z']).round(2)
def F(m,a,thr=.3): return faces(a[m],thr) if m.sum()>20 else None
print('PYLONS')
for nm,p,q,zz in(('S1',-1105,-1087,((12,20),(35,50),(56,60),(64.5,68.5),(69.5,70.6),(71.3,72.5))),('S2',-995.4,-978,((8,18),(35,50),(52,56),(67.5,71.5),(72.8,73.8),(74.6,75.8))),('N1',978,995,((36,50),(57,62),(68,71.8),(72.6,74))),('N2',1078,1095,((35,48),(53,63),(68.5,72.4),(73.2,74.6)))):
  print(nm,'road',road((p+q)/2))
  for lo,hi in zz:
    for s in(1,-1):
      vm=11.7 if nm!='N2' else 17.5
      m=(u>p)&(u<q)&(v*s>vm)&(v*s<26)&(z>lo)&(z<hi)
      # u-faces: use v range within the shaft
      print(f'  z {lo}-{hi} side {s:+d} n {m.sum()} u',F(m,u),'|v|',F(m,abs(v)))
  for s in(1,-1):
    m=(u>p)&(u<q)&(v*s>(11.7 if nm!='N2' else 17.5))&(v*s<26)&(z>road((p+q)/2)+1.8)&(z<80); print('   tops',s,peaks(z[m],.1,.15,60,80,.25))
    k=peaks(z[m],.1,.15,60,80,.25)
    for a,b,n in k:
      t=m&(z>a-.05)&(z<b+.05); print('     ',a,b,'u',np.percentile(u[t],[1,99]).round(2),'|v|',np.percentile(abs(v[t]),[1,99]).round(2)) if n>60 else 0
print('faces taper S1,S2: |v| outer by z')
for nm,p,q in(('S1',-1100.5,-1091.5),('S2',-991,-982),('N1',983,990),('N2',1082.5,1090)):
  r=[]
  for zc in range(8,72,6):
    m=(u>p)&(u<q)&(abs(z-zc)<2)&(abs(v)>14)&(abs(v)<25); 
    if m.sum()>40: r.append((zc,*[float(np.median(abs(v[m&(v*s>0)&(abs(v)>np.percentile(abs(v[m&(v*s>0)]),60))])).round(2)) if (m&(v*s>0)).sum()>20 else None for s in(1,-1)]))
  print(nm,r)
print('ARCH nodes: bottom and top chord z at 7.5 m stations, |v| 14.5..16.5')
xs=np.arange(-1090,-991,7.545)
for q in np.arange(-1089,-992,4.):
  r=[]
  for s in(1,-1):
    m=(abs(u-q)<.35)&(v*s>14.4)&(v*s<16.6)&(z>8)&(z<50.5); 
    if q>-1080 and q<-1003: m&=(z>24)
    pk=[k for k in peaks(z[m],.15,.3,8,51,.3) if k[2]>4]; r.append([(a,b) for a,b,n in pk])
  print(q,r)
m=(u>-1088)&(u<-994)&(z>38)&(z<50)&(abs(v)>10); print('arch rib |v|',peaks(abs(v[m]),.1,.3,10,18,.2))
m=(u>-1088)&(u<-994)&(abs(v)>14)&(abs(v)<17.5); h=z-np.interp(u,rd['u'],rd['z']); print('arch span truss chords rel road',peaks(h[m&(h>-11)&(h<2)],.1,.25,-11,2,.2)); 
for a,b in((-9.5,-1.5),): 
  mm=(u>-1088)&(u<-994)&(h>a)&(h<b)&(abs(v)>12); print('truss |v|',peaks(abs(v[mm]),.1,.3,12,18,.2))

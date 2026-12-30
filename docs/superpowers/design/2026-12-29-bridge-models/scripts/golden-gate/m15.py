import sys; sys.path.insert(0,'/private/tmp/claude-501/s/805967594008/scratchpad/ggb')
from lib import *
u,v,z,c,*_=load(); dl=deckline()
for nm,p,q,vl,vh,lo,hi,ths in(('S1b',-1150,-1134,-13,12,30.5,46,np.arange(0,10,.5)),('S2b',-1198,-1178,-18.5,6,30.5,48,np.arange(6,22,.5)),('S3b',-1262,-1238,-24,-6,44.5,54,np.arange(12,36,1))):
  m=(u>p)&(u<q)&(v>vl)&(v<vh)&(z>lo)&(z<hi)
  def rot(t): a=np.radians(t); return u[m]*np.cos(a)+v[m]*np.sin(a),-u[m]*np.sin(a)+v[m]*np.cos(a)
  best=max(ths,key=lambda t:np.sort(np.histogram(rot(t)[1],np.arange(-800,800,.1))[0])[-3:].sum()); a,b=rot(best); r=np.radians(best)
  ex=np.percentile(a,[1,99]);ey=np.percentile(b,[1,99])
  print(nm,int(m.sum()),'turned',best,'size',(ex[1]-ex[0]).round(1),(ey[1]-ey[0]).round(1),'corners',[(round(float(X*np.cos(r)-Y*np.sin(r)),1),round(float(X*np.sin(r)+Y*np.cos(r)),1)) for X in ex for Y in ey],'horiz',peaks(z[m],.1,.45,lo,hi,.3),'road',dl((p+q)/2).round(1))
T_=np.load(D+'cabletop.npy'); rd=np.load(D+'road.npz')
with open(D+'cable.csv','w') as f:
  f.write('u,cable_top_west,cable_top_east,road\n')
  for q in np.arange(-985,986,5.):
    w=[T_[(T_[:,1]==q)&(T_[:,0]==s),2] for s in(1,-1)]; f.write(f'{q:.0f},'+','.join(f'{x[0]:.2f}' if len(x) else '' for x in w)+f',{np.interp(q,rd["u"],rd["z"]):.2f}\n')
h=z-dl(u)
m=(u>-1240)&(u<-1200)&(h>-13)&(h<-2)&(v>-14)&(v<6); print('S viaduct chords rel road',peaks(h[m],.2,.3,-13,-2,.3),m.sum())
print('min hanger-to-road etc ok')

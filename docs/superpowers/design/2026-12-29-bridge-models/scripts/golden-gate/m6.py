"""Cable again: height of the cable's top edge along the bridge (98th centile of the dense band), then its section stacked."""
import sys; sys.path.insert(0,'/private/tmp/claude-501/s/805967594008/scratchpad/ggb')
from lib import *; import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
u,v,z,*_=load(); T=640.21
B=np.load(D+'cable.npy'); K=(abs(abs(v)-13.72)<1.6)&(abs(u)<1010); U,V,Z=u[K],v[K],z[K]
rd=np.load(D+'road.npz'); road=lambda q:np.interp(q,rd['u'],rd['z'])
P={}
for nm,a,b,deg in(('S',-985,-T-6,3),('M',-T+6,T-6,4),('N',T+6,985,3)):
  m=(B[:,1]>a)&(B[:,1]<b); x,y=B[m,1],B[m,3]+B[m,4]; w=np.ones(len(x),bool)
  for _ in range(8): p=np.polyfit(x[w]/T,y[w],deg); r=y-np.polyval(p,x/T); w=abs(r)<max(.1,3*np.median(abs(r[w])))
  P[nm]=p
def top(q): 
  q=np.asarray(q); return np.where(q<-T,np.polyval(P['S'],q/T),np.where(q>T,np.polyval(P['N'],q/T),np.polyval(P['M'],q/T)))
def slope(q): return (top(np.asarray(q)+.5)-top(np.asarray(q)-.5))
# iterate: residual of the cable top (points |v-vc|<.12) by 5 m
C={}
for it in range(3):
  perp=(Z-top(U))*np.cos(np.arctan(slope(U))); 
  m=(abs(abs(V)-13.72)<.15)&(abs(perp)<(1.2 if it==0 else .5)); T_=[]
  for q in np.arange(-985,986,5.):
    if abs(abs(q)-T)<5: continue
    for s in(1,-1):
      w=m&(abs(U-q)<2.5)&(V*s>0)
      if w.sum()<8: continue
      dz=Z[w]-top(U[w]); h,e=np.histogram(dz,np.arange(-1.3,1.35,.05)); h=np.convolve(h,[1,1,1],'same'); k=e[h.argmax()]+.025; w2=abs(dz-k)<.12; T_.append((s,q,float(top(q))+np.median(dz[w2]),int(w2.sum())))
  T_=np.array(T_)
  for nm,a,b,deg in(('S',-985,-T-5,4),('M',-T+5,T-5,6),('N',T+5,985,4)):
    k=(T_[:,1]>a)&(T_[:,1]<b); x,y=T_[k,1]/T,T_[k,2]; w=np.ones(len(x),bool)
    for _ in range(6): p=np.polyfit(x[w],y[w],deg); r=y-np.polyval(p,x); w=abs(r)<max(.08,3.5*np.median(abs(r[w])))
    P[nm]=p
np.save(D+'cabletop.npy',T_)
for s in(1,-1,0):
  for nm,a,b in(('S',-975,-T-5),('M',-T+5,T-5),('N',T+5,975)):
    k=(T_[:,1]>a)&(T_[:,1]<b)&((T_[:,0]==s)|(s==0)); x,y=T_[k,1],T_[k,2]; w=np.ones(len(x),bool)
    for _ in range(6): p=np.polyfit(x[w],y[w],2); r=y-np.polyval(p,x); w=abs(r)<max(.3,4*np.median(abs(r[w])))
    c=np.polyval(p,[-T,T]); print(s,nm,len(x),w.sum(),'top parabola a,b,c',p,'rms',r[w].std().round(3),'max',abs(r[w]).max().round(2),'at towers',c.round(2),'vertex',(-p[1]/2/p[0]).round(1),np.polyval(p,-p[1]/2/p[0]).round(2))
print('u, cable top W, E, road, top-road')
for q in list(range(-980,-650,40))+[-630]+list(range(-600,601,60))+[630]+list(range(660,981,40)):
  a=[T_[(T_[:,1]==q)&(T_[:,0]==s),2] for s in(1,-1)]; w=[x[0] if len(x) else np.nan for x in a]; print(q,*np.round(w,2),road(q).round(2),(np.nanmean(w)-road(q)).round(2))
f,ax=plt.subplots(1,4,figsize=(22,6))
perp=(Z-top(U))*np.cos(np.arctan(slope(U)))
for a,(lo,hi) in zip(ax,((-900,-700),(-550,-300),(-100,100),(700,900))):
  m=(U>lo)&(U<hi); dens(a,abs(V[m]),perp[m],(12.2,15.2),(-1.6,2.),.03); a.grid(alpha=.4); a.set_title(f'cable section, u {lo}..{hi}'); 
  q=m&(perp>-.95)&(perp<.15); print(lo,hi,'|v| 0.5,2,5,50,95,98,99.5',np.percentile(abs(V[q]),[.5,2,5,50,95,98,99.5]).round(2),'perp 1,5',np.percentile(perp[q],[1,5]).round(2))
plt.tight_layout(); plt.savefig(D+'pics/cable_section.png',dpi=80)

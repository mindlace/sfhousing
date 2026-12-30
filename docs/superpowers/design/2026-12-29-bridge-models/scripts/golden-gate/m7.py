import sys; sys.path.insert(0,'/private/tmp/claude-501/s/805967594008/scratchpad/ggb')
from lib import *
u,v,z,*_=load(); T=640.21
C=np.load(D+'cabletop.npy'); 
def fit(a,b,deg,s=0):
  k=(C[:,1]>a)&(C[:,1]<b)&((C[:,0]==s)|(s==0)); x,y=C[k,1],C[k,2]; w=np.ones(len(x),bool)
  for _ in range(6): p=np.polyfit(x[w]/T,y[w],deg); r=y-np.polyval(p,x/T); w=abs(r)<max(.1,4*np.median(abs(r[w])))
  return p,r[w].std(),w.sum()
pm,rm,_=fit(-T+5,T-5,4); print('main quartic in t=u/640.21',pm.round(4),rm.round(3),'ends',np.polyval(pm,[-1,1]).round(2),'mid',np.polyval(pm,0).round(2),'sag',(np.polyval(pm,[-1,1]).mean()-np.polyval(pm,0)).round(2))
for a,b in((-980,-645),(645,980)):
  p,r,_=fit(a,b,3); print('side',p.round(4),r.round(3),'tower',np.polyval(p,np.sign(a)).round(2))
def top(q): 
  S=fit(-980,-645,3)[0];N=fit(645,980,3)[0]; return np.where(q<-T,np.polyval(S,q/T),np.where(q>T,np.polyval(N,q/T),np.polyval(pm,q/T)))
R=np.load(D+'h.npy'); t=top(u)
m=(abs(abs(v)-13.75)<.6)&(abs(u)<985)&(R>8.5)&(z<t-1.6)
print('hanger points',m.sum())
allp=[]
for nm,a,b in(('S',-985,-650),('M',-630,630),('N',650,985)):
  k=m&(u>a)&(u<b); 
  ph=np.exp(2j*np.pi*u[k]/15.24).sum()
  # best period
  per=np.arange(15.1,15.4,.002); s=[abs(np.exp(2j*np.pi*u[k]/p).sum()) for p in per]; p=per[np.argmax(s)]; print(nm,k.sum(),'period',p,'phase u0',(np.angle(np.exp(2j*np.pi*u[k]/p).sum())/2/np.pi*p).round(2),'coherence',(max(s)/k.sum()).round(2))
# each hanger
seen=[];
for s in(1,-1):
  for i in range(-65,66):
    q=i*15.24
    k=m&(abs(u-q)<1.2)&(v*s>0); 
    exp=float(top(np.array([q]))[0]-1.6-np.interp(q,*[np.load(D+'road.npz')[n] for n in('u','z')])-8.5)
    if k.sum()>5:
      seen.append((s,i,int(k.sum()),np.median(u[k])-q,np.percentile(u[k]-q,2),np.percentile(u[k]-q,98),np.median(abs(v[k])),np.percentile(abs(v[k]),2),np.percentile(abs(v[k]),98),exp))
    elif exp>3: print('no hanger points',s,i,q,int(k.sum()),round(exp,1))
S=np.array(seen); print('hangers seen',len(S),'points each med',np.median(S[:,2]),'min',S[:,2].min(),'offset med',np.median(S[:,3]).round(3),'sd',S[:,3].std().round(3),'u extent',np.median(S[:,4:6],0).round(2),'v med, extent',np.median(S[:,6:9],0).round(2)); print('density pts/m by side/half',[(s,h,(S[(S[:,0]==s)&(np.sign(S[:,1])==h),2]/S[(S[:,0]==s)&(np.sign(S[:,1])==h),9]).mean().round(1)) for s in(1,-1) for h in(1,-1)])
print('first/last index',S[:,1].min(),S[:,1].max(),sorted(set(range(-65,66))-set(S[:,1].astype(int))))
h,e=np.histogram(((u[m]+7.62)%15.24)-7.62,np.arange(-1.5,1.55,.1)); print(dict(zip(e.round(1).tolist(),h.tolist())))
h,e=np.histogram(abs(v[m&(abs((u+7.62)%15.24-7.62)<.8)]),np.arange(13.1,14.4,.05)); print(dict(zip(e.round(2).tolist(),h.tolist())))
print('offsets by i'); 
for i in sorted(set(S[:,1])):
  q=S[S[:,1]==i]; print(int(i),(q[:,3]+i*15.24).round(2).tolist(),end='; ')
import collections
r={}
for nm,a,b in(('S',-62,-43),('M',-41,41),('N',43,62)):
  k=(S[:,1]>=a)&(S[:,1]<=b)&(S[:,2]>40); p=np.polyfit(S[k,1],S[k,3]+S[k,1]*15.24,1); print('\n',nm,k.sum(),'spacing',p.round(4),'rms',np.std(S[k,3]+S[k,1]*15.24-np.polyval(p,S[k,1])).round(3))
# rope pattern stacked on a hanger
q=np.zeros(len(u))+99
for x in S:
  k=m&(abs(u-x[1]*15.24-x[3])<.8)&(v*x[0]>0); q[k]=u[k]-x[1]*15.24-x[3]
h,_,_=np.histogram2d(abs(v[q<9]),q[q<9],[np.arange(13.3,14.2,.1),np.arange(-.5,.55,.1)]); print(h.astype(int))

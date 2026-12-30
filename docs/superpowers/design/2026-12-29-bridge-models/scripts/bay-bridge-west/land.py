import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from bb import *
def road(rng,g0,slope):
  xs=np.arange(*rng,5.); up=[]; z0=g0
  for a in xs:
    x,y,z,c=sl(a-2.5,a+2.5); q=(abs(y)<7)&(abs(z-z0)<1.0)&(c==17) if ((abs(y)<7)&(abs(z-z0)<1.0)&(c==17)).sum()>20 else (abs(y)<7)&(abs(z-z0)<1.0)
    m=np.median(z[q]) if q.sum()>20 else np.nan; up.append(m); z0=(m if np.isfinite(m) else z0)+slope*5
  return xs,np.array(up)
w,uw=road((-1450,-1760,-5) if 0 else (-1455,-1760),53.6,0) if 0 else (None,None)
xs=np.arange(-1455,-1755,-5.); up=[]; z0=53.63
for a in xs:
  x,y,z,c=sl(a-2.5,a+2.5); q=(abs(y)<7)&(abs(z-z0)<.6); m=np.median(z[q]); up.append(m); z0=m-.15
print('west road',[(int(a),round(float(u),2)) for a,u in zip(xs,up)][::4])
xe=np.arange(1435,1575,5.); ue=[]; z0=54.2
for a in xe:
  x,y,z,c=sl(a-2.5,a+2.5); q=(abs(y)<7)&(abs(z-z0)<.6); m=np.median(z[q]); ue.append(m); z0=m-.05
print('east road',[(int(a),round(float(u),2)) for a,u in zip(xe,ue)][::3])
i=(X>-1700)&(X<-1447)&(C!=7)&(np.abs(Y)<15); x,y,z=X[i],Y[i],Z[i]; v=z-np.interp(x,xs[::-1],np.array(up)[::-1])
f,ax=plt.subplots(2,1,figsize=(20,26)); den(ax[0],y,v,(-14,14),(-13,4),.05); ax[0].set_yticks(range(-13,5)); ax[0].set_xticks(range(-14,15)); ax[0].grid(alpha=.25)
q=(v<-2.6)&(v>-6.4)&(abs(y)>10.9)&(abs(y)<12.3); print(q.sum())
for lo,hi in((-1700,-1590),(-1588,-1560),(-1557,-1450)):
  k=q&(x>lo)&(x<hi); b=max((((np.histogram2d(x[k]%P/P,v[k],[45,8])[0])**2).sum()/k.sum()**2*360,P) for P in np.arange(17,21,.004)); print(lo,hi,k.sum(),'double panel',b)
k=(abs(y)>10.6)&(abs(y)<12.6); den(ax[1],x[k],v[k],(-1700,-1448),(-13,4),.12,'auto'); ax[1].set_xticks(range(-1700,-1448,10)); ax[1].grid(alpha=.25)
plt.tight_layout(); plt.savefig(D+'/land.png',dpi=55)
def pk(v,lo,hi,fr=.03,mn=20,b=.1):
  h,e=np.histogram(v,np.arange(lo,hi,b)); m=max(mn,h.sum()*fr); return [(round(float(e[k]+b/2),2),int(h[k])) for k in range(1,len(h)-1) if h[k]>=m and h[k]>=h[k-1] and h[k]>h[k+1]]
print('levels |y| 11-12',pk(v[(abs(y)>11)&(abs(y)<12)],-13,3)); print('levels |y|<9',pk(v[(abs(y)<9)],-13,-1,.02))

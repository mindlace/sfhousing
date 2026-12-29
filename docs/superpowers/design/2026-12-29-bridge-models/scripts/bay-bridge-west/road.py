import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from bb import *
o=decks()
xs=np.arange(-1700,1640,5.); up=[];lo=[];nu=[];nl=[]
for a in xs:
  x,y,z,c=sl(a-2.5,a+2.5)
  zd=np.interp(a,o['upper'][:,0],o['upper'][:,2]); zd=np.nan if False else zd
  q=(abs(y)<7)&(abs(z-zd)<1); up.append(np.median(z[q]) if q.sum()>20 else np.nan); nu.append(q.sum())
  q=(abs(y)<8.0)&(z<up[-1]-7)&(z>up[-1]-9); lo.append(np.median(z[q]) if q.sum()>=8 else np.nan); nl.append(q.sum())
up,lo,nu,nl=map(np.array,(up,lo,nu,nl)); np.savez(D+'/road.npz',x=xs,up=up,lo=lo)
du=up-np.interp(xs,o['upper'][:,0],o['upper'][:,2]); dl=lo-np.interp(xs,o['lower'][:,0],o['lower'][:,2])
s=(xs>-1465)&(xs<1435)
print('drawn upper - measured: ',np.nanpercentile(-du[s],[5,50,95]),'pts',nu[s].sum())
print('measured lower road - drawn lower: ',np.nanpercentile(dl[s],[5,25,50,75,95]),'pts',nl[s].sum(),'stations',np.isfinite(dl[s]).sum())
print('upper-lower road',np.nanpercentile((up-lo)[s],[5,25,50,75,95]))
print([(int(a),round(float(u),2),round(float(l),2)) for a,u,l in zip(xs,up,lo)][::10])
# accumulated levelled cross-section
i=(X>-1700)&(X<1640)&(C!=7)&(np.abs(Y)<14); x,y,z=X[i],Y[i],Z[i]; g=np.isfinite(up); v=z-np.interp(x,xs[g],up[g])
np.savez(D+'/lev.npz',x=x,y=y,v=v.astype('f4'))
f,ax=plt.subplots(2,2,figsize=(27,20)); ax=ax.ravel()
R=[('main spans',(( -985,-320),(-280,40),(140,440),(480,1145))),('SF side span',((-1340,-1020),)),('land spans',((-1465,-1375),)),('YBI side span',((1180,1430),))]
for a,(ti,rs) in zip(ax,R):
  k=np.zeros(len(x),bool)
  for r in rs:k|=(x>r[0])&(x<r[1])
  den(a,y[k],v[k],(-12.5,12.5),(-12,4),.04); a.set_title(ti+' heights from upper road'); a.set_xticks(range(-12,13)); a.set_yticks(range(-12,5)); a.grid(alpha=.25)
plt.tight_layout(); plt.savefig(D+'/xs_lev.png',dpi=62)
f,ax=plt.subplots(1,2,figsize=(24,18)); k=np.zeros(len(x),bool)
for r in R[0][1]:k|=(x>r[0])&(x<r[1])
den(ax[0],y[k],v[k],(-12,-7),(-11,2.5),.025); den(ax[1],y[k],v[k],(7,12),(-11,2.5),.025)
for a in ax:a.set_yticks(np.arange(-11,2.6,.5));a.grid(alpha=.25)
plt.tight_layout(); plt.savefig(D+'/xs_edge.png',dpi=62)

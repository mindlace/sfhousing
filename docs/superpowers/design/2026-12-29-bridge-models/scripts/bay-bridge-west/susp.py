import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from bb import *
c=np.load(D+'/cable.npz'); rd=np.load(D+'/road.npz'); g=np.isfinite(rd['up'])
f,ax=plt.subplots(6,2,figsize=(24,40)); 
for i,(n,lo,hi) in enumerate([('SF side',-1430,-1092),('W2-W3',-1075,-388),('W3-W4',-371,-36),('W4-W5',36,371),('W5-W6',388,1075),('YB side',1092,1400)]):
  for j,sg in enumerate((1,-1)):
    r=c[f'{n}{sg:+d}']; A=np.polyfit(r[:,0],r[:,2],4)
    x,y,z,cl=sl(lo,hi); u=y*sg; zc=np.polyval(A,x); ro=np.interp(x,rd['x'][g],rd['up'][g])
    q=(u>9.2)&(u<10.9)&(z<zc-1.6)&(z>ro+3.0); x,u,z=x[q],u[q],z[q]
    best=max(((np.histogram(x%P,np.arange(0,P,.15))[0]**2).sum()/P,P) for P in np.arange(9.1,9.4,.002)); P=best[1]
    h,e=np.histogram(x%P,np.arange(0,P,.1)); hh=np.convolve(h,np.ones(12),'same'); ph=(e[hh.argmax()]+.05); 
    w=(x-ph+P/2)%P-P/2; k=np.round((x-w-ph)/P).astype(int); near=abs(w)<.8
    cen=[np.median(x[near&(k==kk)]) for kk in np.unique(k[near]) if (near&(k==kk)).sum()>12]; cc=[(near&(k==kk)).sum() for kk in np.unique(k[near]) if (near&(k==kk)).sum()>12]
    B=np.polyfit(np.round((np.array(cen)-cen[0])/P),cen,1)
    print(n,sg,'pts',len(x),'on suspender grid %.0f%%'%(100*near.mean()),'spacing %.3f (fit %.4f)'%(P,B[0]),'seen',len(cen),'of',int((hi-lo)/P)+1,'first %.2f last %.2f'%(cen[0],cen[-1]),'pts each median',np.median(cc), 'X mod: nearest truss nodes?')
    den(ax[i,j],w[near],u[near],(-.8,.8),(9.2,10.9),.02); ax[i,j].set_title(f'{n} {sg}'); ax[i,j].grid(alpha=.3)
    hh,ee=np.histogram(w[near],np.arange(-.8,.81,.1)); print('   x hist',hh.tolist()); hh,ee=np.histogram(u[near],np.arange(9.2,10.91,.1)); print('   y hist',hh.tolist())
plt.tight_layout(); plt.savefig(D+'/susp.png',dpi=40)

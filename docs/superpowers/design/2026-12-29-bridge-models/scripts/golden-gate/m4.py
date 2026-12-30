import sys; sys.path.insert(0,'/private/tmp/claude-501/s/805967594008/scratchpad/ggb')
from lib import *
u,v,z,c,*_=load(); T=640.21; dl=deckline()
# road profile: median of the roadway |v| 4..8.5
g=np.arange(-1100,1240,4.); rz=[]
r=(abs(v)<8.5)&(abs(v)>1.5)&(abs(z-dl(u))<1.2)
i=np.floor((u[r]+1102)/4).astype(int); zr=z[r]; o=np.argsort(i,kind='stable'); i=i[o]; zr=zr[o]
s=np.searchsorted(i,np.arange(len(g)+1)); rz=np.array([np.median(zr[a:b]) if b>a+5 else np.nan for a,b in zip(s[:-1],s[1:])])
ok=~np.isnan(rz); 
np.savez(D+'road.npz',u=g[ok],z=rz[ok])
print('road - drawn deck line: median',np.nanmedian((rz-dl(g))[ok]).round(3),'5/95',np.percentile((rz-dl(g))[ok],[5,95]).round(3))
for q in (-1090,-985,-640,-600,-480,-320,-160,0,160,320,480,600,640,800,985,1090): print(q,np.interp(q,g[ok],rz[ok]).round(2),dl(q).round(2),end=' | ')
m=ok&(abs(g)<630); p=np.polyfit(g[m],rz[m],4); print('\nmain span quartic',p,'rms',np.std(rz[m]-np.polyval(p,g[m])).round(3)); p=np.polyfit(g[m],rz[m],2); print('quad',p,'rms',np.std(rz[m]-np.polyval(p,g[m])).round(3))
for a,b in((-960,-660),(660,960)):
  m=ok&(g>a)&(g<b); p=np.polyfit(g[m],rz[m],1); print('side span slope',a,b,p,'rms',np.std(rz[m]-np.polyval(p,g[m])).round(3))
R=np.interp(u,g[ok],rz[ok]); h=z-R
np.save(D+'h.npy',h)
for nm,a,b in(('main S half',-625,-30),('main N half',30,610),('S side',-965,-660),('N side',660,970)):
  print('\n==',nm)
  w=(u>a)&(u<b)&(h>-14)&(h<4)
  for vl,vh in((0,.5),(2,8.5),(9.5,10.2),(10.5,12.8),(13,13.4),(13.5,14.4),(14.4,14.8),(15.5,16.5),(18,19),(20.5,21)):
    m=w&(abs(v)>=vl)&(abs(v)<vh); print('|v|',vl,vh,m.sum(),peaks(h[m],.05,.12,-14,4,.12))
  for lo,hi,vv in((-8,-2,'truss body'),(-9.3,-8,'bottom chord'),(-1.2,-.3,'top chord strip'),(-7.6,-6.2,'net')):
    m=w&(h>lo)&(h<hi)&(abs(v)>11.5)&(abs(v)<25); print(vv,m.sum(),'|v| pct 2,10,50,90,98',np.percentile(abs(v[m]),[2,10,50,90,98]).round(2),peaks(abs(v[m]),.05,.4,11.5,25,.1))

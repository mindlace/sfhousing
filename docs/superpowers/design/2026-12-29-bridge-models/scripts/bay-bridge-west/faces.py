import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from bb import *
from scipy.optimize import least_squares
T={'W2':-1083.7,'W3':-379.3,'W5':379.3,'W6':1083.7}
def peak(v,lo,hi,mn=12,b=.06):
  v=v[(v>lo)&(v<hi)]
  if len(v)<mn: return np.nan,0
  h,e=np.histogram(v,np.arange(lo,hi+b,b)); h3=np.convolve(h,[1,1,1],'same'); k=h3.argmax()
  if h3[k]<mn or h3[k]<.45*len(v): return np.nan,0
  c=e[k]+b/2; q=abs(v-c)<.12; return np.median(v[q]),q.sum()
def outY(z,top): return np.where(z<45,15.0-(z-20)*.046,13.85-(z-45)*.0205)
allr=[]
for n,x0 in T.items():
  tall=n in('W3','W5'); ztop=149 if tall else 135; print('==',n)
  x,y,z,c=sl(x0-9,x0+9); rows=[]
  for h in np.arange(15,ztop,4.):
    if abs(h-(60 if not tall else 73))<9: continue
    row=[h+2]
    q=(z>=h)&(z<h+4); xx=x[q]-x0; ay=abs(y[q]); sg=np.sign(y[q]); yo=outY(h+2,0)+(.55 if tall else 0)-(0.0)
    tilt=0
    w=lambda s:(sg==s)
    r={}
    for s in(1,-1):
      u=w(s)
      r['yo%+d'%s]=peak(ay[u&(abs(xx)<1.0)],yo-.9,yo+.9)
      yy=r['yo%+d'%s][0]; yy=yo if np.isnan(yy) else yy
      m=u&(abs(xx)>1.7)&(abs(xx)<5)
      r['yw%+d'%s]=peak(ay[m],yy-1.9-(.6 if h<30 else 0),yy-.45)
      r['yi%+d'%s]=peak(ay[m],yy-4.7,yy-2.2)
      r['yc%+d'%s]=peak(ay[u&(abs(xx)<1.0)],yy-5,yy-2.6)
      m=u&(ay<yy-1.2)&(ay>yy-2.7)
      hw=2.45+(135-h)*.0085+max(0,45-h)*.032+(.12 if tall else 0)
      r['xm%+d'%s]=peak(xx[m],-hw-.75,-hw+.75); r['xp%+d'%s]=peak(xx[m],hw-.75,hw+.75)
      m=u&(ay<yy+.05)&(ay>yy-.7) ; r['cm%+d'%s]=peak(xx[m],-1.9,-.9,6); r['cp%+d'%s]=peak(xx[m],.7,1.9,6)
    rows.append([h+2]+[r[k][0] for k in r]+[r[k][1] for k in r]); names=list(r)
  a=np.array(rows,float); print('z    '+' '.join(f'{k:>6}' for k in names))
  for q in a: print('%5.0f'%q[0],' '.join('%6.2f'%v for v in q[1:17]))
  np.save(D+f'/faces_{n}.npy',a)
  print('fits: value@z20, @z45(break), @z130  resid  n')
  for i,k in enumerate(names):
    v=a[:,1+i]; g=np.isfinite(v)
    if g.sum()<4: print(k,'few');continue
    zz=a[g,0];v=v[g]; f=lambda p:np.where(zz<p[3],p[0]+(p[3]-zz)*p[1],p[0]+(p[3]-zz)*p[2])-v
    best=min((least_squares(lambda p:f([*p,zb]),[v.mean(),0,0],loss='soft_l1',f_scale=.05) for zb in range(24,62,2)),key=lambda r:r.cost) if (zz<45).sum()>=3 and (zz>60).sum()>=3 else None
    if best is None: 
      A=np.polyfit(zz,v,1); print(k,'line',np.round(A,4)); continue
    # recompute break
    cs=[(least_squares(lambda p:f([*p,zb]),[v.mean(),0,0],loss='soft_l1',f_scale=.05),zb) for zb in range(24,62,2)]; b,zb=min(cs,key=lambda r:r[0].cost)
    p=b.x; val=lambda q:p[0]+(zb-q)*(p[1] if q<zb else p[2]); print(k,'break z',zb,'| z14 %.2f z%d %.2f z130 %.2f'%(val(14),zb,p[0],val(130)),'slope below %.4f above %.4f'%(p[1],p[2]),'rms %.3f'%np.sqrt(np.median(f([*p,zb])**2)),'n',int(a[:,17+i].sum()))

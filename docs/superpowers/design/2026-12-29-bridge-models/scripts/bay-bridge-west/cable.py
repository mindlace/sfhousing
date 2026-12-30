import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from bb import *
from scipy.optimize import least_squares
P=dict(a0=-1560,W1=-1439.5,W2=-1083.7,W3=-379.3,W4a=-29.4,W4b=29.4,W5=379.3,W6=1083.7,a1=1405)
SP=[('SF back','a0','W1'),('SF side','W1','W2'),('W2-W3','W2','W3'),('W3-W4','W3','W4a'),('W4-W5','W4b','W5'),('W5-W6','W5','W6'),('YB side','W6','a1')]
rd=np.load(D+'/road.npz'); g=np.isfinite(rd['up']); road=lambda x:np.interp(x,rd['x'][g],rd['up'][g])
out={}
def trace(sg,lo,hi):
  xs=np.arange(lo+7,hi-5,6.); x,y,z,c=sl(lo,hi); q=(abs(y*sg-10.06)<.62); x,y,z=x[q],y[q]*sg,z[q]; rows=[]
  zs=[]
  for a in xs:
    k=abs(x-a)<1.; v=z[k]; v=v[v>road(a)+(1.25 if lo>-1445 else -3)]
    if len(v)<25: zs.append(np.nan);continue
    h,e=np.histogram(v,np.arange(v.min(),v.max()+.6,.3)); h=h+np.r_[h[1:],0]; zs.append(e[h.argmax()]+.3)
  zs=np.array(zs); ok=np.isfinite(zs); A=np.polyfit(xs[ok],zs[ok],4)
  for _ in range(8):
    r=zs-np.polyval(A,xs); ok=np.isfinite(zs)&(abs(r)<max(.6,2*np.nanmedian(abs(r)))); A=np.polyfit(xs[ok],zs[ok],4)
  f=lambda t:np.polyval(A,t)
  for a in xs:
    k=(abs(x-a)<2.5)&(abs(z-f(x))<.75); 
    if k.sum()<80: continue
    s=np.polyval(np.polyder(A),a); cs=1/np.hypot(1,s)
    yy,dz=y[k],(z[k]-f(x[k]))*cs   # perpendicular offset
    # cylinder: seen from above: fit circle robustly, ropes >0.7 m above are cut
    fn=lambda p:np.hypot(yy-p[0],dz-p[1])-p[2]
    b=least_squares(fn,[10.06,0,.4],loss='soft_l1',f_scale=.03,bounds=([9.7,-.6,.25],[10.4,.6,.65])); 
    i=abs(b.fun*0+fn(b.x))<.08
    if i.sum()<60: continue
    rows.append([a,b.x[0]*sg,f(a)+b.x[1]/cs,b.x[2],i.sum(),np.std(fn(b.x)[i])])
  return np.array(rows)
sad={}
allc={}
for n,a,b in SP:
  for sg in(1,-1):
    try: r=trace(sg,P[a],P[b])
    except Exception as e: print(n,sg,'fail',e); continue
    if len(r)<8: print(n,sg,'few',len(r)); continue
    allc[f'{n}{sg:+d}']=r
    def fit(d):
      A=np.polyfit(r[:,0],r[:,2],d)
      for _ in range(5):
        e=r[:,2]-np.polyval(A,r[:,0]); k=abs(e)<max(.15,4*np.median(abs(e))); A=np.polyfit(r[k,0],r[k,2],d)
      return A,e,k
    A,e,k=fit(2); 
    B,e3,k3=fit(4)
    vx=-A[1]/2/A[0]
    print(f'{n}{sg:+d} n={len(r)} pts={int(r[:,4].sum())} y={np.median(r[:,1]):.3f} r={np.median(r[:,3]):.3f} [{np.percentile(r[:,3],25):.2f},{np.percentile(r[:,3],75):.2f}] | parab z={A[0]:.6e}(x-{vx:.1f})^2+{np.polyval(A,vx):.2f} rms {np.std(e[k]):.3f} max {abs(e[k]).max():.2f} kept {k.sum()} | quartic rms {np.std(e3[k3]):.3f} | ends of span: z({P[a]})={np.polyval(B,P[a]):.2f} z({P[b]})={np.polyval(B,P[b]):.2f} min {r[r[:,2].argmin(),0]:.0f} {r[:,2].min():.2f}')
np.savez(D+'/cable.npz',**allc)
print()
for n,a,b in SP:
  xs=np.linspace(P[a],P[b],17)[1:-1]; print(n)
  L,R=allc.get(n+'+1'),allc.get(n+'-1')
  for t in xs:
    o=[]
    for r in(L,R):
      if r is None: o.append('   -  '); continue
      i=np.argsort(abs(r[:,0]-t))[:4]; o.append('%.2f'%np.polyval(np.polyfit(r[i,0]-t,r[i,2],1),0) if abs(r[i[0],0]-t)<15 else '  -  ')
    print('  X %7.1f  L %s R %s  road %.2f'%(t,*o,road(t)))

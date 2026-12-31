"""Tower legs by height: core and wings, outer and inner faces; the drawing's cross beside them."""
import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from sb import *
T={'W2':-1083.7,'W3':-379.4,'W5':379.35,'W6':1083.55}
def face(v,lo,hi,mn=12):
  v=v[(v>lo)&(v<hi)]
  if len(v)<mn: return np.nan,len(v)
  h,e=np.histogram(v,np.arange(lo,hi+.06,.05)); h2=np.convolve(h,np.ones(3),'same'); c=e[h2.argmax()]+.025; k=abs(v-c)<.11; return float(np.median(v[k])),int(k.sum())
H=[(13,15),(15,18),(18,22),(22,27),(27,32),(32,38),(38,44),(44,50),(50,57),(57,63),(79,86),(86,94),(94,102),(102,110),(110,118),(118,126),(126,132),(132,136),(138,144),(144,150)]
res={}
for n,x0 in T.items():
  x,y,z=sl(x0-7,x0+7); print(n,' z: core outer +Y -Y | core half X (outer end) | wing outer | wing half X w e | wing inner | core inner'); R=[]
  for l,h in H:
    if n in('W2','W6') and l>=132: continue
    q=(z>l)&(z<h)&(abs(y)>7.8)&(abs(y)<17); dx=x-x0; o=[]
    for s in (1,-1): o.append(face(y[q&(abs(dx)<1.0)]*s,11.5,16.6))
    co=np.nanmean([a[0] for a in o]) if any(np.isfinite(a[0]) for a in o) else np.nan
    zone=(abs(y)<co-1.1)&(abs(y)>co-2.4)                    # through the wings
    w=[face(-dx[q&zone],1.9,5.4),face(dx[q&zone],1.9,5.4)]
    wh=np.nanmean([a[0] for a in w]) if any(np.isfinite(a[0]) for a in w) else np.nan
    c=face(abs(dx[q&(abs(y)>co-.6)]),.9,1.6)
    wo=face(abs(y[q&(abs(dx)>1.6)&(abs(dx)<(wh if np.isfinite(wh) else 3)-.15)]),co-2.0,co-.35)
    wi=face(abs(y[q&(abs(dx)>1.75)&(abs(dx)<(wh if np.isfinite(wh) else 3)-.15)]),co-3.6,co-2.2,8)
    ci=face(abs(y[q&(abs(dx)<1.0)]),co-4.3,co-3.1,8)
    R.append(((l+h)/2,co,c[0],wo[0],wh,wi[0],ci[0])); f=lambda a:'%.2f(%d)'%a if np.isfinite(a[0]) else '-(%d)'%a[1]
    print('  %5.1f'%((l+h)/2),f(o[0]),f(o[1]),'|',f(c),'|',f(wo),'|',f(w[0]),f(w[1]),'|',f(wi),'|',f(ci))
  res[n]=np.array(R)
print('HALVES together: outer core face, wing half X, off the leg table by z; depths')
for a,b in (('W2','W6'),('W3','W5')):
  A,B=res[a],res[b]; M=np.nanmean([A,B],0); print(a,b); print(np.round(M,2))
  for i,nm in ((1,'core outer'),(4,'wing half X')):
    for l,h in ((13,40 if a=='W2' else 46),(48,150)):
      k=(M[:,0]>l)&(M[:,0]<h)&np.isfinite(M[:,i]); P=np.polyfit(M[k,0],M[k,i],1); print('  ',nm,(l,h),'%.4f z %+.3f'%tuple(P),'max off %.2f'%abs(M[k,i]-np.polyval(P,M[k,0])).max(),'at ends %.2f %.2f'%(np.polyval(P,l),np.polyval(P,h)))
  print('   core less wing outer',np.round(M[:,1]-M[:,3],2),' wing depth',np.round(M[:,3]-M[:,5],2),' core depth',np.round(M[:,1]-M[:,6],2))
np.savez(OUT+'/legs.npz',**res)

"""Main cables: at each station a circle is fitted to the points of a 4 m piece, its slope taken out."""
import sys; sys.path.insert(0,'/private/tmp/claude-501/s/805967594008/scratchpad/ggb')
from lib import *
from scipy.optimize import least_squares
u,v,z,*_=load(); T=640.21; dl=deckline()
sag=lambda q:84.6+(226.3-84.6)*(q/T)**2
def first(q):
  a=abs(q)
  if a<=T: return sag(q)
  # side span: from the picture, 226 at tower to ~69 at 980
  t=(a-T)/(985-T); return 226.3+(66.8-226.3)*t-4*11.5*t*(1-t) 
K=(abs(abs(v)-13.72)<1.3)&(abs(u)<1010)
U,V,Zz=u[K],v[K],z[K]; o=np.argsort(U); U,V,Zz=U[o],V[o],Zz[o]
def sta(q,side,z0,sl,tol,R=None):
  a,b=np.searchsorted(U,[q-2,q+2]); uu,vv,zz=U[a:b],V[a:b],Zz[a:b]-sl*(U[a:b]-q)
  m=(vv*side>0)&(abs(zz-z0)<tol); return uu[m],vv[m],zz[m]
def fit(q,side,z0,sl):
  # coarse: the densest 0.6 m of height
  _,vv,zz=sta(q,side,z0,sl,6)
  if len(zz)<30: return None
  s=np.sort(zz); n=np.searchsorted(s,s+.55)-np.arange(len(s)); 
  z1=np.median(s[n.argmax():n.argmax()+n.max()]); z1-=.15
  c=np.array([side*13.72,z1-.1,.47])
  for it in range(6):
    d=np.hypot(vv-c[0],zz-c[1]); m=abs(d-c[2])<(.3 if it<2 else .15)
    if m.sum()<25: return None
    r=least_squares(lambda p:np.hypot(vv[m]-p[0],zz[m]-p[1])-p[2],c,loss='soft_l1',f_scale=.03); c=r.x
    c[2]=np.clip(c[2],.3,.7)
  return c[0],c[1],c[2],int(m.sum()),float(np.std(r.fun)) if False else float(np.std(np.hypot(vv[m]-c[0],zz[m]-c[1])-c[2]))
out=[]
for side in(1,-1):
  for q in np.arange(-990,991,5.0):
    if abs(abs(q)-T)<6: continue
    # slope from the first guess
    sl=(first(q+2)-first(q-2))/4
    f=fit(q,side,first(q),sl)
    if f: out.append((side,q,*f))
A=np.array(out)
# second pass with a smooth slope
def smooth(A):
  P={}
  for side in(1,-1):
    for nm,a,b in(('S',-985,-T-6),('M',-T+6,T-6),('N',T+6,985)):
      m=(A[:,0]==side)&(A[:,1]>a)&(A[:,1]<b); x,y=A[m,1],A[m,3]; w=np.ones(len(x),bool)
      for _ in range(8):
        p=np.polyfit(x[w],y[w],2); r=y-np.polyval(p,x); w=abs(r)<max(.15,3*np.median(abs(r[w])))
      P[side,nm]=(p,w,x,y,r)
  return P
P=smooth(A)
B=[]
for side in(1,-1):
  for q in np.arange(-990,991,5.0):
    if abs(abs(q)-T)<6: continue
    p=P[side,'M' if abs(q)<T else 'S' if q<0 else 'N'][0]; c=np.polyval(p,q); s=2*p[0]*q+p[1]
    _,vv,zz=sta(q,side,c,s,1.0)
    c=np.array([side*13.72,c,.47]);ok=True
    for it in range(8):
      d=np.hypot(vv-c[0],zz-c[1]); m=abs(d-c[2])<(.35 if it<3 else .12)
      if m.sum()<25: ok=False;break
      r=least_squares(lambda k:np.hypot(vv[m]-k[0],zz[m]-k[1])-k[2],c,loss='soft_l1',f_scale=.03); c=r.x
    if ok: B.append((side,q,*c,int(m.sum()),float(np.std(r.fun))))
B=np.array(B); np.save(D+'cable.npy',B); P=smooth(B)
for k,(p,w,x,y,r) in P.items():
  m=(B[:,0]==k[0])&np.isin(B[:,1],x[w]); print(k,'n',len(x),'kept',w.sum(),'parabola',p,'rms kept',np.std(r[w]).round(3),'max',abs(r[w]).max().round(2),'at tower axis',np.polyval(p,[-T,T]).round(2),'vertex',(-p[1]/2/p[0]).round(1),np.polyval(p,-p[1]/2/p[0]).round(2),'R med',np.median(B[m,4]).round(3),'|v|',np.median(abs(B[m,2])).round(3),'pts',int(np.median(B[m,5])))
dlr=np.load(D+'road.npz'); road=lambda q:np.interp(q,dlr['u'],dlr['z'])
print('u  west(+v)c  east c  n  mean  mean-roadmeasured')
for q in list(range(-980,-650,40))+[-630,-620]+list(range(-600,601,60))+[620,630]+list(range(660,981,40)):
  r=B[(abs(B[:,1]-q)<=2.5)]; 
  a=[r[r[:,0]==s] for s in(1,-1)]
  print(q,*[f'{x[0,3]:.2f} (r {x[0,4]:.2f} v {x[0,2]:.2f} n {int(x[0,5])})' if len(x) else '-' for x in a],'road',road(q).round(2))

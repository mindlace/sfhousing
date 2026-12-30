import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from bb import *
d=np.load(D+'/lev.npz'); x,y,v=(d[k].astype(float) for k in'xyv')
R=[('land',-1620,-1445),('SFside',-1430,-1088),('W2W3',-1076,-386),('W3W4',-372,-36),('W4W5',36,372),('W5W6',388,1076),('YBside',1092,1420)]
f,ax=plt.subplots(len(R),1,figsize=(17,44))
for a,(n,lo,hi) in zip(ax,R):
  for sg in(1,-1):
    q=(x>lo)&(x<hi)&(v<-2.6)&(v>-6.4)&(y*sg>9.4)&(y*sg<10.7); xx=x[q]; vv=v[q]
    if q.sum()<300: print(n,sg,'few',q.sum()); continue
    b=None
    for P in np.arange(18.1,18.7,.004):
      h=np.histogram2d(xx%P/P,vv,[45,8])[0]; s=(h**2).sum()/h.sum()**2*360
      if b is None or s>b[0]: b=(s,P)
    s,P=b
    # bottom apex phase: symmetric point where diagonals meet at bottom (mirror correlation)
    ph=np.arange(0,P,.05); h=np.histogram2d(xx%P,vv,[np.linspace(0,P,185),8])[0]; h/=h.sum(0)
    cc=[]
    for k in range(184):
      g=np.roll(h,-k,0); cc.append((g*np.roll(g[::-1],1,0)).sum())
    cc=np.array(cc); k=np.argsort(cc)[::-1][:1][0]; c1=k*P/184+P/368
    # which of c1, c1+P/2 is low apex: diagonals near it at v=-6
    near=lambda c:((abs((xx-c+P/2)%P-P/2)<3.2)&(vv<-5)).sum()-((abs((xx-c+P/2)%P-P/2)<3.2)&(vv>-4)).sum()
    c=c1 if near(c1)>near(c1+P/2) else (c1+P/2)%P
    f0=c+P*np.ceil((lo-c)/P); print(n,sg,'pts',q.sum(),'double panel %.3f panel %.3f contrast %.2f'%(P,P/2,s),'low nodes at %.2f ... %.2f'%(f0,c+P*np.floor((hi-c)/P)))
    if sg==1:
      Q=(x>lo)&(x<hi)&(abs(y)>9.4)&(abs(y)<11.1)&(y>0); den(a,(x[Q]-c)%P,v[Q],(0,18.5),(-11,2),.05); a.set_title(f'{n} P={P:.3f}'); a.set_yticks(range(-11,3)); a.set_xticks(range(19)); a.grid(alpha=.2)
plt.tight_layout(); plt.savefig(D+'/fold.png',dpi=60)

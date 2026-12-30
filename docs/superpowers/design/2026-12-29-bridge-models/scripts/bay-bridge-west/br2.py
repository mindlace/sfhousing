import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from bb import *
T={'W2':-1083.8,'W3':-379.3,'W5':379.3,'W6':1083.7}
def lines(x,y,z,yr,zr):
  # best top line z=a+b|y| by density of points within .12 m
  q=(abs(y)>yr[0])&(abs(y)<yr[1])&(z>zr[0])&(z<zr[1]); u=abs(y[q]);w=z[q]; b=(0,)
  for s in np.r_[np.arange(-1.3,-.6,.02),np.arange(.6,1.3,.02)]:
    a=w-s*(u-yr[0]); h,e=np.histogram(a,np.arange(a.min(),a.max()+.2,.12)); k=h.argmax()
    if h[k]>b[0]: b=(int(h[k]),s,e[k]+.06)
  return b,u,w
R={'W2':[('up1',(2.6,7),(108,115)),('dn1',(2.6,7),(98,104)),('up2',(2.6,7),(129,135)),('dn2',(2.6,7),(119.5,125)),('up3',(2.6,7),(86,92)),('dn3',(2.6,7),(76,82)),('low up',(2,7),(29,35)),('low dn',(3,8),(20,26.5)),('hid',(5,9),(38,43))],
   'W3':[('up1',(2.6,7),(100,106)),('dn1',(2.6,7),(89,96)),('up2',(2.6,7),(121,128)),('dn2',(2.6,7),(112,118)),('up3',(2.6,7),(142,149)),('dn3',(2.6,7),(133,139)),('low up',(2,7),(34,41)),('low dn',(3,8),(24,31)),('hid',(4,8),(48,54))]}
R['W6']=R['W2'];R['W5']=R['W3']
for n,x0 in T.items():
  x,y,z,c=sl(x0-2.2,x0+2.2)
  for t,yr,zr in R[n]:
    b,u,w=lines(x,y,z,yr,zr)
    if len(b)<3 or b[0]<12: print(n,t,'weak',b);continue
    q=(abs(y)>yr[0])&(abs(y)<yr[1]); dv=z[q]-(b[2]+b[1]*(abs(y[q])-yr[0])); cs=1/np.hypot(1,b[1]); h,e=np.histogram(dv*cs,np.arange(-3,.6,.1)); xx=x[q][abs(dv*cs)<.15]-x0
    med=np.median(h[18:29]); lo=e[np.flatnonzero(h>.4*med)[0]]
    # first bin from the top going down where density drops for 3 bins
    k=29
    while k>2 and h[k-3:k].mean()>.35*med: k-=1
    print(n,t,'n',b[0],'slope %.2f'%b[1],'z at |y|=0 %.2f at 9 %.2f'%(b[2]-b[1]*yr[0],b[2]+b[1]*(9-yr[0])),'depth perp ~%.1f'%(-e[k]),'x width',np.round(np.percentile(xx,[2,98]),2))
  for a,b_ in(((40,62) if n in('W2','W6') else (44,74)),):
    q=(abs(y)<.9)&(z>a)&(z<b_); h,e=np.histogram(z[q],np.arange(a,b_,1)); print('  centre hidden zone',dict(zip(e[:-1].astype(int).tolist(),h.tolist())))

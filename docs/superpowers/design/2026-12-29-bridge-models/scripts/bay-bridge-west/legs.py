import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from bb import *
T={'W2':-1083.7,'W3':-379.7,'W5':379.7,'W6':1083.7}
f,ax=plt.subplots(4,6,figsize=(30,24))
for j,(n,x0) in enumerate(T.items()):
  x,y,z,c=sl(x0-9,x0+9)
  for i,h in enumerate((16,35,58,90,115,132)):
    q=(abs(z-h)<2.5)&(y>5); den(ax[j,i],x[q]-x0,y[q],(-7,7),(6,19),.05); ax[j,i].set_title(f'{n} z{h}'); ax[j,i].grid(alpha=.3); ax[j,i].set_xticks(range(-7,8)); ax[j,i].set_yticks(range(6,20))
  print(n)
  for h in (14.5,16,20,30,40,50,58,70,80,90,100,110,120,130,135,140,146,149):
    o=[]
    for sg in(1,-1):
      q=(abs(z-h)<1)&(y*sg>8.0)&(y*sg<18)&(abs(x-x0)<8)
      if q.sum()<60: o.append(None);continue
      xx,yy=x[q]-x0,y[q]*sg
      # leg: drop outliers with few neighbours
      from scipy.spatial import cKDTree
      p=np.c_[xx,yy]; k=np.array([len(a) for a in cKDTree(p).query_ball_point(p,.3)])>=max(3,q.sum()//150)
      xx,yy=xx[k],yy[k]
      o.append([int(k.sum())]+[round(float(v),2) for v in(np.percentile(xx,.5),np.percentile(xx,99.5),np.percentile(yy,.5),np.percentile(yy,99.5))])
    print(h,o)
plt.tight_layout(); plt.savefig(D+'/legs.png',dpi=48)

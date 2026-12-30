import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from bb import *
f,ax=plt.subplots(2,4,figsize=(44,30)); ax=ax.ravel()
def fr(a,x0,x1,yl,zl,t,res=.12):
  x,y,z,c=sl(x0,x1); den(a,y,z,yl,zl,res); a.set_title(t); a.grid(alpha=.25)
fr(ax[0],-1448,-1433,(-22,22),(2,66),'W1 pier front')
fr(ax[1],-1590,-1557,(-18,18),(2,54),'steel tower bent, both bents')
fr(ax[2],-1705,-1690,(-22,22),(2,52),'SF anchorage front face')
fr(ax[3],1431,1440,(-24,24),(22,60),'YBI anchorage face')
fr(ax[4],1561,1573.2,(-34,34),(44,78),'tunnel portal')
x,y,z,c=sl(1555,1585); den(ax[5],x,z,(1555,1585),(44,78),.1); ax[5].set_title('portal side, all Y')
x,y,z,c=sl(-1452,-1428); den(ax[6],x,z,(-1452,-1428),(2,66),.1); ax[6].set_title('W1 side, all Y')
x,y,z,c=sl(1425,1470); q=abs(y)>10; den(ax[7],x[q],z[q],(1425,1470),(20,60),.1); ax[7].set_title('YBI anch side')
plt.tight_layout(); plt.savefig(D+'/ends2.png',dpi=40)
def pk(v,lo,hi,fr=.05,mn=20,b=.1):
  h,e=np.histogram(v,np.arange(lo,hi,b)); m=max(mn,h.sum()*fr); return [(round(float(e[k]+b/2),2),int(h[k])) for k in range(1,len(h)-1) if h[k]>=m and h[k]>=h[k-1] and h[k]>h[k+1]]
def box(n,xr,zs,yl=(8,20)):
  x,y,z,c=sl(*xr)
  for l,h in zs:
    q=(z>l)&(z<h)&(abs(y)<yl[1]); qq=q&(abs(y)>yl[0]); print(n,l,h,'X',pk(x[q],*xr),'|Y|',pk(abs(y[qq]),*yl))
box('W1',(-1450,-1430),((5,10),(11.5,13.5),(15,30),(30,41),(42,50),(56,58.5)))
x,y,z,c=sl(-1450,-1430); q=abs(y)>12.3; print('W1 z levels |y|>12.3',pk(z[q],2,68,.02)); q=abs(y)<8; print('portal levels mid',pk(z[q],56,68,.05,5)); q=(z>59.5)&(z<62.5)&(abs(y)<9);print('sign gantry X',np.percentile(x[q],[1,99]))
box('bentA',(-1592,-1584),((9,14),(15,35))); box('bentB',(-1563,-1555),((9,14),(15,35)))
box('SFanch',(-1752,-1690),((5,10),(16,30),(30,34),(36,44)),(9,18))
x,y,z,c=sl(-1752,-1690); q=(abs(y)>10.5)&(abs(y)<16); print('SF anch z levels',pk(z[q],2,52,.02))
box('YBanch',(1428,1480),((30,42),(44,53)),(9,19)); x,y,z,c=sl(1437,1462); q=(abs(y)>11)&(abs(y)<14.5); print('YB anch z',pk(z[q],25,60,.03))
x,y,z,c=sl(1560,1573); 
for yy in range(-24,25,2):
  q=abs(y-yy)<.6; v=z[q&(z>53.5)]; print(yy,'lowest above road %.1f top %.1f'%(np.percentile(v[v>56],1) if (v>56).any() else 0,v.max() if len(v) else 0),end=' | ')
print()
# land cable
for sg in(1,-1):
  x,y,z,c=sl(-1690,-1595); q=abs(y*sg-10.05)<.7; x,z=x[q],z[q]; A=[.17,0]; g=(z>10)&(z<34); x,z=x[g],z[g]
  A=np.polyfit(x,z,1); 
  for _ in range(20):
    r=z-np.polyval(A,x); k=abs(r)<max(.5,np.percentile(abs(r),60)); A=np.polyfit(x[k],z[k],1)
  k=abs(z-np.polyval(A,x))<.5; Q=np.polyfit(x[k],z[k],2); print('back stay',sg,k.sum(),'slope',A[0],'z at -1693',np.polyval(A,-1693),'z at -1590',np.polyval(A,-1590),'z at -1440',np.polyval(A,-1440),'quad',Q)

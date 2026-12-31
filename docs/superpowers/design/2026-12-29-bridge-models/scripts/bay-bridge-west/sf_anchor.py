"""The San Francisco anchorage: faces by height, ledges, the leaning buttresses, the tops."""
import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from sb import *
x,y,z=sl(-1760,-1688); a=abs(y)
def face(v,lo,hi,b=.1):
  v=v[(v>lo)&(v<hi)]
  if len(v)<15: return '-'
  h,e=np.histogram(v,np.arange(lo,hi+b,b)); h2=h[:-1]+h[1:]; c=e[h2.argmax()+1]; k=abs(v-c)<.13; return '%.2f(%d)'%(np.median(v[k]),k.sum())
print('SIDES by z: rear block X -1744..-1733, rear steps -1731.5..-1730.2 and -1747..-1746, main -1728..-1705, front part -1703..-1694')
for l,h in ((5,11),(11.8,14.8),(16.2,20),(20,25),(25,30),(30,34),(34.8,37.6),(39.2,43.5),(44,46),(46,48)):
  print((l,h),*[(n,s,face(y[(x>p)&(x<q)&(z>l)&(z<h)]*s,11.2,16.6)) for n,p,q in (('rear',-1744,-1733),('step',-1731.2,-1730.4),('step2',-1747.2,-1746),('main',-1728,-1706),('front',-1701.5,-1694)) for s in (1,-1)],sep='  ')
for nm,q in (('rear',(a>14.2)&(a<16)&(x>-1744)&(x<-1733)),('main',(a>12.6)&(a<15.2)&(x>-1728)&(x<-1706)),('front',(a>12.4)&(a<15)&(x>-1701.5)&(x<-1693)),('buttress front',(a>7)&(a<12)&(x>-1701)&(x<-1692.8)),('between |y|<5',(a<5)&(x>-1701)&(x<-1692.8))): print('LEDGES',nm,pk(z[q],3.5,50,.1,.02))
def line(q,s):
  A=np.array([s,0.]); A[1]=np.median(x[q]-s*z[q])
  for w in (1.5,1,.6,.4,.3,.3,.3): e=x[q]-np.polyval(A,z[q]); g=abs(e)<w; A=np.polyfit(z[q][g],x[q][g],1)
  return A,g.sum(),(x[q]-np.polyval(A,z[q]))[g].std()
for n,b,l,h,s,c in (('buttress |y| 7-12.5, z 16.5-33',(a>7)&(a<12.5),16.5,33,-1/3,-1699),('buttress z 12-15.5',(a>7)&(a<12.5),12,15.5,-.4,-1695),('buttress z 5-11',(a>7)&(a<13.5),5,11,0,-1693.2),('middle front |y|<5.5 z 12-30',(a<5.5),12,30,-1/8,-1701),('middle z 5-11',(a<5.5),5,11,0,-1700.2)):
  q=b&(z>l)&(z<h)&(abs(x-(c+s*(z-(l+h)/2)))<2.5); 
  if q.sum()>25: A,k,r=line(q,s); print(n,'x=%.4f z %+.2f'%tuple(A),k,round(r,3),'ends z%.1f: %.2f, z%.1f: %.2f'%(l,np.polyval(A,l),h,np.polyval(A,h)))
for l,h in ((5,11),(17,22),(22,28),(28,33)): q=(z>l)&(z<h)&(a>5)&(a<13)&(x>-1702)&(x<-1692.9); print('buttress inner edge |y| at',(l,h),np.round(np.percentile(a[q],[1,3]),2))
for l,h in ((16.5,33),(39,43.5)): q=(z>l)&(z<h)&(a>12.6)&(a<15.3)&(x>-1710)&(x<-1700); print('main/front corner x',(l,h),pk(x[q],-1706,-1699,.1,.05))
q=(z>16)&(z<33)&(a>13)&(a<16); print('rear steps x',pk(x[q&(a>14.1)&(a<15)],-1750,-1728,.1,.05)); q=(z>24)&(z<44)&(a>11)&(a<15); print('back face x',pk(x[q],-1750,-1745,.1,.08))
f=(a>10)&(a<16)&(z>47); print('rear block top z',pk(z[f&(x<-1730)],47,51,.1,.05),'x',np.round(np.percentile(x[f&(x<-1729.5)&(z>47.8)&(a<15)],[2,98]),2),'|y|',np.round(np.percentile(a[f&(x>-1745)&(x<-1733)],[1,99]),2)); print('top by x',[(t,round(float(np.median(z[f&(abs(x-t)<1)])),2)) for t in (-1746,-1742,-1738,-1734,-1731)])
f=(a>10)&(a<14)&(z>47); print('front blocks top z',pk(z[f&(x>-1707)&(x<-1699)],46.5,50,.1,.05),'x',np.round(np.percentile(x[f&(x>-1709)&(x<-1699)&(a<12.3)],[2,98]),2),'|y|',np.round(np.percentile(a[f&(x>-1706)&(x<-1700)],[1,99]),2))
q=(a>9)&(a<14)&(x>-1728)&(x<-1708)&(z>44); print('side wall over the upper road z',pk(z[q],44,48,.1,.05),'|y|',pk(a[q&(z>45.6)],9,14,.1,.05))
r=np.load(OUT+'/road.npz'); print('upper road',[(t,round(float(np.interp(t,r['x'],r['up'])),2)) for t in (-1747,-1740,-1730,-1720,-1710,-1705,-1693)])
q=(z>38.8)&(z<44.4)&(a>12)&(a<13.8)&(x>-1730)&(x<-1704); print('columns between the roads, x with points on the outer face',[(round(float(c),1),int(k)) for c,k in zip(np.arange(-1730,-1704,.5),np.histogram(x[q&(a>12.95)],np.arange(-1730,-1703.9,.5))[0])]); q&=(a<12.9); print('  sills z',pk(z[q],38,45,.1,.05)); q=(a>11.5)&(a<13.8)&(x>-1727)&(x<-1709)&(z>43); print('  lintel z',pk(z[q],43,47,.1,.05))

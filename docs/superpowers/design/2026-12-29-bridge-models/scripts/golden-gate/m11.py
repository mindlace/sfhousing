import sys; sys.path.insert(0,'/private/tmp/claude-501/s/805967594008/scratchpad/ggb')
from lib import *
u,v,z,c,*_=load(); rd=np.load(D+'road.npz'); road=lambda q:np.interp(q,rd['u'],rd['z']).round(2)
def rotfit(m,th):
  a=np.radians(th); return u[m]*np.cos(a)+v[m]*np.sin(a), -u[m]*np.sin(a)+v[m]*np.cos(a)
for nm,p,q,vl,vh,lo,hi,ths in(('N1',1138,1163,-20,20,30,56,(0,)),('N2',1206,1232,-20,20,30,56,(0,)),('N3',1268,1300,-10,30,32,56,np.arange(8,20,.5)),('S1b',-1155,-1130,-18,16,31,46,np.arange(-2,12,.5)),('S2b',-1202,-1176,-26,10,31,49,np.arange(5,25,.5)),('S3b',-1262,-1238,-24,-6,44,54,np.arange(10,40,1))):
  m=(u>p)&(u<q)&(v>vl)&(v<vh)&(z>lo)&(z<hi)
  best=max(ths,key=lambda t:np.sort(np.histogram(rotfit(m,t)[1],np.arange(-700,700,.1))[0])[-3:].sum())
  a,b=rotfit(m,best); r=np.radians(best)
  cu,cv=np.median(a),np.median(b)
  print('\n',nm,'n',m.sum(),'turned',best)
  pa=peaks(a,.1,.3,a.min(),a.max(),.6); pb=peaks(b,.1,.12,b.min(),b.max(),.6)
  print('  along faces',[(x,y,n) for x,y,n in pa if n>30],'\n  across faces',[(x,y,n) for x,y,n in pb if n>30])
  for x in (a.min(),a.max()): pass
  ex=np.percentile(a,[1,99]); ey=np.percentile(b,[1,99]); 
  print('  corners (u,v)',[(round(X*np.cos(r)-Y*np.sin(r),1),round(X*np.sin(r)+Y*np.cos(r),1)) for X in ex for Y in ey],'size',(ex[1]-ex[0]).round(2),(ey[1]-ey[0]).round(2))
  mm=(u>p)&(u<q)&(v>vl)&(v<vh)&(z>5)&(z<road((p+q)/2)-6); A,Bb=rotfit(mm,best); k=(A>ex[0])&(A<ex[1])&(Bb>ey[0]+.3)&(Bb<ey[1]+.2); print('  horizontals z',peaks(z[mm][k],.1,.3,10,62,.3),'ground c2',np.percentile(z[(u>p)&(u<q)&(v>vl)&(v<vh)&(c==2)],[5,50,95]).round(1),'road',road((p+q)/2))
# viaduct truss chords
print('\nviaduct trusses rel road')
h=z-np.interp(u,rd['u'],rd['z'])
for nm,a,b in(('N west 14.4',1165,1205),('N west 13.2',1095,1140),('N east -8.7',1165,1205),('S w/e ',-1135,-1104)):
  for s in(1,-1):
    for vl,vh in((8,9.6),(12.8,13.6),(13.9,14.8)):
      m=(u>a)&(u<b)&(h>-16)&(h<-.4)&(v*s>vl)&(v*s<vh); print(nm,s,(vl,vh),m.sum(),peaks(h[m],.1,.3,-16,0,.2) if m.sum()>60 else '')

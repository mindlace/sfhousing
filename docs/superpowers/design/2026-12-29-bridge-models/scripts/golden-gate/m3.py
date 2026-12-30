import sys; sys.path.insert(0,'/private/tmp/claude-501/s/805967594008/scratchpad/ggb')
from lib import *
u,v,z,*_=load(); T=640.21
for s in(-T,T):
  du=abs(u-s); av=abs(v); print('\nTOWER',s)
  for (lo,hi) in((104,115),(144,155),(178,189),(210,219)):
    m=(du<3)&(av<9.5)&(z>lo)&(z<hi); print('strut bottom',zp:=peaks(z[m],.1,.45,lo,hi,.25), 'du of it', np.percentile(du[m&(abs(z-(lo+6))<.6)],[2,50,98]).round(2) if (m&(abs(z-(lo+6))<.6)).sum() else '')
    b=(du<2.7)&(av<9.5)&(z>lo)&(z<lo+hi-lo); 
    h,e=np.histogram(z[b],np.arange(lo,hi,.1)); k=h.argmax(); q=b&(abs(z-e[k])<.25); print('   peak z',round(np.median(z[q]),2),q.sum(),'du',np.percentile(du[q],[2,50,98]).round(2))
  # haunches: per |v| bin, z extent of points with du<3
  for (lo,hi,nm) in((78,109.7,'h1'),(125,149.3,'h2'),(163,183.0,'h3'),(195,214.0,'h4')):
    r=[]
    for a in np.arange(5,11,.5):
      m=(du<3.2)&(av>=a)&(av<a+.5)&(z>lo)&(z<hi)
      r.append((float(a),int(m.sum()),*(np.percentile(z[m],[3,50,97]).round(1).tolist() if m.sum()>8 else ()),*(np.percentile(du[m],[10,50,90]).round(1).tolist() if m.sum()>8 else ())))
    print(nm,r)
  # below deck
  for lo,hi in((14.5,30),(30,45),(45,62),(62,66),(66,72)):
    m=(du<8)&(av<9.5)&(z>lo)&(z<hi); print('between legs below deck',lo,hi,m.sum(),peaks(z[m],.2,.5,lo,hi) if m.sum() else '')
  # pier
  for zz in (0.5,1.5,2.5,4,6,8,10,12,12.8):
    m=(abs(z-zz)<.5)&(du<13)&(av<26); q1=m&(av<16)&(du>8);q2=m&(du<3.5)&(av>18)
    print('pier z',zz,m.sum(),'du half',np.median(du[q1]).round(2) if q1.sum() else '','|v| half',np.median(av[q2]).round(2) if q2.sum() else '')
  for hv in range(0,22,2):
    m=(z>7)&(z<9)&(du<13)&(av>hv)&(av<hv+2)&(du>1); 
    if m.sum(): print((hv,int(m.sum()),float(np.median(du[m]).round(2))),end=' ')

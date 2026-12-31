import sys; sys.path.insert(0,'/private/tmp/claude-501/s/805967594008/scratchpad/ggb')
from lib import *
u,v,z,*_=load(); T=640.21
def zp(m,lo,hi,thr=.25,res=.1): return peaks(z[m],res,thr,lo,hi,.25)
for s in(-T,T):
  du=abs(u-s); av=abs(v)
  print('\nTOWER',s)
  for (lo,hi) in((108,124),(147,164),(181,197),(212,227)):
    print('strut',lo,hi)
    for a,b in((0,3),(3,6),(6,8),(8,9.5),(9.5,11)):
      m=(du<2.0)&(av>=a)&(av<b)&(z>lo)&(z<hi); print('  |v|',a,b,m.sum(),zp(m,lo,hi))
    m=(du<4)&(av<9)&(z>lo+4)&(z<hi-7); print('  thick |du| 5/50/95',np.percentile(du[m],[5,50,95]).round(2),m.sum())
  # setbacks: horizontal surfaces: ledge z where |du| face retreats
  for nm,m,lo,hi in(('ledge du 6-6.8',(du>6.0)&(du<6.8)&(av>12.3)&(av<15),76,135),('ledge du 4.95-5.7',(du>4.95)&(du<5.7)&(av>12.3)&(av<15),125,170),('ledge du 3.9-4.6',(du>3.9)&(du<4.6)&(av>12.3)&(av<15),165,222),
     ('ledge |v| 16.5-17.3 du<1.5',(du<1.5)&(av>16.55)&(av<17.2),76,232),('ledge |v| 15.5-16.3',(du<2.4)&(av>15.6)&(av<16.2),76,232),('proud du>7.1',(du>7.05)&(du<8.0)&(av>11)&(av<17),82,232),('proud v>17.6',(du<6)&(av>17.65)&(av<18.6),82,232),('proud du 6-7 above 124',(du>6.0)&(du<7)&(av>11)&(av<17),124,232),('du 4.9-5.8 >164',(du>4.95)&(du<5.8)&(av>11)&(av<17),164,232),
     ('base ledge 7.1-7.9',(du>7.1)&(du<7.9)&(av>11.5)&(av<16),12,30),('base ledge v17.6-18.3',(du<2.5)&(av>17.6)&(av<18.3),12,30),('pier top',(du>8.3)&(du<9.5)&(av<18),10,17),('pier top v',(du<4)&(av>19)&(av<20.2),3,17),('pier mid between legs',(du<7)&(av<9),10,17)):
    q=m&(z>lo)&(z<hi); print(' ',nm,q.sum(),zp(q,lo,hi,.2))
  # top
  for a,b in((0,2),(2,4),(12.3,13.2),(13.2,14.2),(14.2,15.2),(15.4,16.5)):
    q=(du<5)&(av>a)&(av<b)&(z>221); print('  top |v|',a,b,q.sum(),zp(q,221,235,.15),'max',z[q].max())
  for sg in(1,-1):
    q=(du<3)&(v*sg>12.5)&(v*sg<15)&(z>229); print('   finial',sg,q.sum(),np.percentile(z[q],[50,99,100]).round(2),'du',np.percentile((u-s)[q],[1,99]).round(2),'v',np.percentile(v[q],[1,99]).round(2))

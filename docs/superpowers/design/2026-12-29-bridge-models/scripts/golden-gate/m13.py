import sys; sys.path.insert(0,'/private/tmp/claude-501/s/805967594008/scratchpad/ggb')
from lib import *; import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
u,v,z,c,*_=load()
f,ax=plt.subplots(2,3,figsize=(24,17)); A=ax.flat
for a,(uu,t,lo) in zip(A,((-1091.15,'S1 north face',0),(-1101.2,'S1 south face',0),(-981.3,'S2 north face',0),(-991.4,'S2 south face',0),(981.8,'N1 south face',25),(1090.8,'N2 north face',20))):
  m=(abs(u-uu)<.35)&(abs(v)<27)&(z<78); dens(a,v[m],z[m],(-27,27),(lo,78),.25); a.set_title(f'{t} u={uu}'); a.grid(alpha=.4); a.set_xticks(range(-25,26,5)); a.set_yticks(range(lo,79,5))
plt.tight_layout(); plt.savefig(D+'pics/pylon_faces.png',dpi=70)

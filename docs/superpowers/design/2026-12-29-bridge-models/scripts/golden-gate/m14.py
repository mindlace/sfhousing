import sys; sys.path.insert(0,'/private/tmp/claude-501/s/805967594008/scratchpad/ggb')
from lib import *; import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
u,v,z,c,*_=load(); T=640.21
f,ax=plt.subplots(2,3,figsize=(26,18)); A=ax.flat
m0=np.minimum(abs(u-T),abs(u+T))
for a,(lo,hi,vv) in zip(A,((90,124,14),(140,164,14),(174,197,14),(205,232,17))):
  m=(m0<2.6)&(z>lo)&(z<hi)&(abs(v)<vv); dens(a,abs(v[m]),z[m],(0,vv),(lo,hi),.1); a.set_title('both towers, folded, |du|<2.6'); a.grid(alpha=.4); a.set_xticks(range(0,vv+1))
s=np.where(u>0,u-T,u+T)
m=(m0<6)&(z>220)&(abs(abs(v)-13.7)<2.4); dens(A[4],s[m],z[m],(-6,6),(220,232),.08); A[4].set_title('leg top side'); A[4].grid(alpha=.4)
m=(m0<12)&(z>10)&(z<24)&(abs(v)<24); dens(A[5],s[m],z[m],(-12,12),(10,24),.1); A[5].set_title('leg base side'); A[5].grid(alpha=.4)
plt.tight_layout(); plt.savefig(D+'pics/strut_detail.png',dpi=70)

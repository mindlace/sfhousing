import sys; sys.path.insert(0,'/private/tmp/claude-501/s/805967594008/scratchpad/ggb')
from lib import *; import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
u,v,z,*_=load(); T=640.21
f,axs=plt.subplots(2,3,figsize=(22,16)); A=axs.flat
m=(abs(u+T)<40)&(z<12); dens(A[0],v[m],u[m]+T,(-60,60),(-40,40),.3); A[0].set_title('S pier and fender plan z<12')
m=(abs(u+T)<40)&(abs(v)<4); dens(A[1],u[m]+T,z[m],(-32,32),(-2,20),.12); A[1].set_title('S fender |v|<4 (along)')
m=(abs(u+T)<4)&(abs(v)<60); dens(A[2],v[m],z[m],(-55,55),(-2,20),.15); A[2].set_title('S fender |du|<4 (across)')
m=(abs(u-T)<40)&(z<18); dens(A[3],v[m],u[m]-T,(-60,60),(-40,40),.3); A[3].set_title('N pier plan z<18')
m=(abs(u+T)<8)&(abs(v)<27); dens(A[4],v[m],z[m],(-27,27),(58,82),.1); A[4].set_title('S tower at the deck |du|<8')
m=(abs(u+T)<8)&(abs(v)<20); dens(A[5],v[m],z[m],(-20,20),(212,234),.1); A[5].set_title('S tower top')
for a in A: a.grid(alpha=.3)
plt.tight_layout(); plt.savefig(D+'pics/pier.png',dpi=80)
f,axs=plt.subplots(3,1,figsize=(22,17)); A=axs.flat
m=(abs(u)<4)&(abs(v)<30); dens(A[0],v[m],z[m],(-25,25),(68,92),.08); A[0].set_title('section midspan |u|<4')
m=(abs(u+300)<8)&(abs(v)<30); dens(A[1],v[m],z[m],(-25,25),(65,89),.08); A[1].set_title('section u -300 +-8')
m=(abs(u+850)<8)&(abs(v)<30); dens(A[2],v[m],z[m],(-25,25),(54,78),.08); A[2].set_title('section u -850 +-8')
for a in A: a.grid(alpha=.3); a.set_xticks(range(-25,26,1)); a.tick_params(labelsize=7)
plt.tight_layout(); plt.savefig(D+'pics/sections.png',dpi=85)
f,axs=plt.subplots(4,1,figsize=(22,17)); A=axs.flat
for a,(p,q,lo,hi) in zip(A,((-120,0,68,90),(-480,-360,60,95),(-880,-760,54,82),(760,880,54,85))):
  m=(u>p)&(u<q)&(abs(v)>11)&(abs(v)<15.5); dens(a,u[m],z[m],(p,q),(lo,hi),.12); a.grid(alpha=.3); a.set_title('truss side 11<|v|<15.5'); a.set_xticks(np.arange(p,q+1,5))
plt.tight_layout(); plt.savefig(D+'pics/truss.png',dpi=85)

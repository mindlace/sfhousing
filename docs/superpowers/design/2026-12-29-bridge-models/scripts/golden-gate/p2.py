import sys; sys.path.insert(0,'/private/tmp/claude-501/s/805967594008/scratchpad/ggb')
from lib import *; import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
u,v,z,*_=load(); T=640.21
f,axs=plt.subplots(1,4,figsize=(22,22))
for k,s in enumerate((-T,T)):
  m=(abs(u-s)<9)&(abs(v)<27); dens(axs[2*k],v[m],z[m],(-27,27),(-3,235),.25); axs[2*k].set_title(f'tower u={s} front |du|<9')
  m=(abs(u-s)<27)&(abs(v)<25)&(abs(v)>11.5); dens(axs[2*k+1],u[m]-s,z[m],(-27,27),(-3,235),.25); axs[2*k+1].set_title('side, 11.5<|v|<25')
for a in axs: a.set_yticks(range(0,236,5)); a.set_xticks(range(-25,26,5)); a.grid(alpha=.35)
plt.tight_layout(); plt.savefig(D+'pics/towers.png',dpi=85)
f,axs=plt.subplots(3,4,figsize=(22,17))
for r,s in enumerate((-T,T)): pass
zs=[(5,12),(15,20.5),(25,60),(85,118),(130,158),(170,190),(200,212),(215,222),(223,226),(226,229),(229,234),(73,80)]
for a,(lo,hi) in zip(axs.flat,zs):
  m=(abs(u+T)<30)&(abs(v)<48)&(z>lo)&(z<hi); dens(a,v[m],u[m]+T,(-26,26),(-20,20),.2); a.set_title(f'S tower plan z {lo}..{hi}'); a.grid(alpha=.35)
plt.tight_layout(); plt.savefig(D+'pics/towerS_plan.png',dpi=80)

import sys; sys.path.insert(0,'/private/tmp/claude-501/s/805967594008/scratchpad/ggb')
from lib import *; import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
u,v,z,*_=load()
f,axs=plt.subplots(4,1,figsize=(20,16))
for ax,(a,b) in zip(axs,((-1330,-630),(-660,40),(-40,660),(620,1320))):
  m=(abs(v)<25)&(u>a)&(u<b); dens(ax,u[m],z[m],(a,b),(-15,240),.6); ax.set_title(f'side elevation |v|<25, u {a}..{b}'); ax.grid(alpha=.3)
plt.tight_layout(); plt.savefig(D+'pics/side.png',dpi=95); plt.close()
f,axs=plt.subplots(4,1,figsize=(20,16))
for ax,(a,b) in zip(axs,((-1430,-980),(-1000,-550),(550,1000),(980,1430))):
  m=(u>a)&(u<b); dens(ax,u[m],v[m],(a,b),(-75,75),.4); ax.set_title('plan all z'); ax.grid(alpha=.3)
plt.tight_layout(); plt.savefig(D+'pics/plan.png',dpi=95)

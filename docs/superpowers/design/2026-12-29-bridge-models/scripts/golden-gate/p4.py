import sys; sys.path.insert(0,'/private/tmp/claude-501/s/805967594008/scratchpad/ggb')
from lib import *; import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
u,v,z,*_=load()
def g(a,xs=10,ys=5):
  a.grid(alpha=.35); x=a.get_xlim(); y=a.get_ylim(); a.set_xticks(np.arange(np.ceil(x[0]/xs)*xs,x[1]+.1,xs)); a.set_yticks(np.arange(np.ceil(y[0]/ys)*ys,y[1]+.1,ys)); a.tick_params(labelsize=8)
f,ax=plt.subplots(3,1,figsize=(24,22))
m=(u>-1260)&(u<-960)&(abs(v)<20); dens(ax[0],u[m],z[m],(-1260,-960),(-2,82),.3); ax[0].set_title('S end, |v|<20'); g(ax[0])
m=(u>-1110)&(u<-970)&(abs(v)<16.5); dens(ax[1],u[m],z[m],(-1110,-970),(-2,80),.15); ax[1].set_title('arch |v|<16.5'); g(ax[1],5)
m=(u>-1260)&(u<-960); dens(ax[2],u[m],v[m],(-1260,-960),(-40,40),.3); ax[2].set_title('S end plan'); g(ax[2])
plt.tight_layout(); plt.savefig(D+'pics/south.png',dpi=80); plt.close()
f,ax=plt.subplots(2,3,figsize=(24,18)); A=ax.flat
for a,(p,q,t) in zip(A,((-1102,-1088,'S pylon S1'),(-992,-978,'S pylon S2'),(-1048,-1036,'arch crown'),(-1078,-1066,'arch near S1'),(-1205,-1190,'bent ~-1187'),(-1165,-1135,'bent ~-1143'))):
  m=(u>p)&(u<q)&(abs(v)<32); dens(a,v[m],z[m],(-32,32),(-2,80),.15); a.set_title(f'{t} u {p}..{q}'); g(a,5)
plt.tight_layout(); plt.savefig(D+'pics/south_sec.png',dpi=78); plt.close()
f,ax=plt.subplots(3,1,figsize=(24,22))
m=(u>950)&(u<1320)&(abs(v)<26); dens(ax[0],u[m],z[m],(950,1320),(5,82),.3); ax[0].set_title('N end, |v|<26'); g(ax[0])
m=(u>960)&(u<1110)&(abs(v)<26); dens(ax[1],u[m],z[m],(960,1110),(20,80),.15); ax[1].set_title('N pylons |v|<26'); g(ax[1],5)
m=(u>950)&(u<1330); dens(ax[2],u[m],v[m],(950,1330),(-40,40),.3); ax[2].set_title('N end plan'); g(ax[2])
plt.tight_layout(); plt.savefig(D+'pics/north.png',dpi=80); plt.close()
f,ax=plt.subplots(2,3,figsize=(24,18)); A=ax.flat
for a,(p,q,t) in zip(A,((978,996,'N pylon N1'),(1078,1095,'N pylon N2'),(1010,1070,'N housing'),(1140,1162,'N bent 1'),(1208,1230,'N bent 2'),(1270,1295,'N bent 3'))):
  m=(u>p)&(u<q)&(abs(v)<32); dens(a,v[m],z[m],(-32,32),(5,80),.15); a.set_title(f'{t} u {p}..{q}'); g(a,5)
plt.tight_layout(); plt.savefig(D+'pics/north_sec.png',dpi=78)

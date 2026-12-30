import sys; sys.path.insert(0,'/private/tmp/claude-501/s/805967594008/scratchpad/ggb')
from lib import *; import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
u,v,z,*_=load()
def g(a,xs=5,ys=5):
  a.grid(alpha=.35); x=a.get_xlim(); y=a.get_ylim(); a.set_xticks(np.arange(np.ceil(x[0]/xs)*xs,x[1]+.1,xs)); a.set_yticks(np.arange(np.ceil(y[0]/ys)*ys,y[1]+.1,ys)); a.tick_params(labelsize=7)
f,ax=plt.subplots(3,2,figsize=(26,20)); A=ax.flat
for a,(p,q,lo,hi,t) in zip(A,((1130,1310,40,57,'N bents z 40..57'),(1090,1310,57,66,'N viaduct truss z 57..66'),(-1270,-1100,29.5,50,'S bents z 29.5..50'),(-1270,-1100,50,58,'S viaduct truss z 50..58'),(-1270,-975,24,27.45,'S z 24..27.45 anchorage walls'),(960,1100,40,50,'N housing z 40..50'))):
  m=(u>p)&(u<q)&(z>lo)&(z<hi); dens(a,u[m],v[m],(p,q),(-45,45),.2); a.set_title(t); g(a,10)
plt.tight_layout(); plt.savefig(D+'pics/ends_plan.png',dpi=75); plt.close()
f,ax=plt.subplots(2,4,figsize=(26,13)); A=ax.flat
for a,(p,q,t,lo,hi) in zip(A,((-1104,-1088,'S1 z 40..60',40,60),(-1104,-1088,'S1 z 66.. ',66,78),(-994,-978,'S2 z 40..56',40,56),(-994,-978,'S2 z 69.5..',69.5,78),(979,994,'N1 z 36..54',36,54),(979,994,'N1 z 69.5..',69.5,78),(1078,1094,'N2 z 52..64',52,64),(1078,1094,'N2 z 69.5..',69.5,78))):
  m=(u>p)&(u<q)&(z>lo)&(z<hi); dens(a,v[m],u[m],(-26,26),(p,q),.12); a.set_title(t); g(a,5,2)
plt.tight_layout(); plt.savefig(D+'pics/pylons_plan.png',dpi=75)

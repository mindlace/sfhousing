import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from bb import *
f,ax=plt.subplots(2,4,figsize=(30,38))
for j,(n,x0) in enumerate([('W2',-1082),('W3',-379),('W5',381),('W6',1084)]):
  x,y,z,c=sl(x0-14,x0+14); q=abs(x-x0)<7
  den(ax[0,j],y[q],z[q],(-22,22),(-2,164),.15); ax[0,j].set_title(n+' across'); ax[0,j].set_yticks(range(0,165,5)); ax[0,j].set_xticks(range(-20,21,5)); ax[0,j].grid(alpha=.2)
  q=(abs(y)>8.6); den(ax[1,j],x[q]-x0,z[q],(-14,14),(-2,164),.15); ax[1,j].set_title(n+f' along, X-{x0}'); ax[1,j].set_yticks(range(0,165,5));ax[1,j].grid(alpha=.2)
plt.tight_layout(); plt.savefig(D+'/tow.png',dpi=50)

import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from bb import *
T={'W2':-1083.7,'W3':-379.3,'W5':379.3,'W6':1083.7}
def pk(v,lo,hi,mn,b=.1):
  h,e=np.histogram(v,np.arange(lo,hi,b)); out=[]
  for k in range(1,len(h)-1):
    if h[k]>=mn and h[k]>=h[k-1] and h[k]>h[k+1]: out.append((round(e[k]+b/2,1),int(h[k])))
  return out
for n,x0 in T.items():
  x,y,z,c=sl(x0-1.9,x0+1.9)
  for nm,q in(('centre |Y|<.8',abs(y)<.8),('Y 4..5',(abs(y)>4)&(abs(y)<4.4)),('Y 7.9-8.4',(abs(y)>7.9)&(abs(y)<8.4))):
    print(n,nm,pk(z[q],-1,164,12))
f,ax=plt.subplots(1,3,figsize=(33,30))
for a,(n,lo,hi) in zip(ax,[('W2',10,62),('W3',10,76),('W2',62,148)]):
  x,y,z,c=sl(T[n]-3,T[n]+3); den(a,y,z,(-17,17),(lo,hi),.08); a.set_yticks(range(lo,hi,2)); a.set_xticks(range(-16,17,2)); a.grid(alpha=.25); a.set_title(n)
plt.tight_layout(); plt.savefig(D+'/brace.png',dpi=55)

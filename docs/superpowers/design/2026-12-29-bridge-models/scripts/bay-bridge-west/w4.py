import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from bb import *
f,ax=plt.subplots(3,3,figsize=(34,32))
x,y,z,c=sl(-45,45)
q=abs(x)<30; den(ax[0,0],y[q],z[q],(-26,26),(-2,92),.12); ax[0,0].set_title('across, whole'); ax[0,0].set_yticks(range(0,92,5))
q=y>7; den(ax[0,1],x[q],z[q],(-45,45),(-2,92),.12); ax[0,1].set_title('left side'); ax[0,1].set_yticks(range(0,92,5))
q=(x<-27)&(x>-34); den(ax[0,2],y[q],z[q],(-26,26),(-2,92),.12); ax[0,2].set_title('SF face'); ax[0,2].set_yticks(range(0,92,5))
for a,(l,h) in zip(ax[1:].ravel(),[(80.6,90),(76,80.6),(60,76),(20,60),(8,14),(0.8,8)]):
  q=(z>l)&(z<h); den(a,x[q],y[q],(-45,45),(-35,35),.15); a.set_title(f'z {l}-{h}')
for a in ax.ravel(): a.grid(alpha=.25)
plt.tight_layout(); plt.savefig(D+'/w4.png',dpi=48)
def pkx(v,lo,hi,mn,b=.1):
  h,e=np.histogram(v,np.arange(lo,hi,b)); return [(round(float(e[k]+b/2),2),int(h[k])) for k in range(1,len(h)-1) if h[k]>=mn and h[k]>=h[k-1] and h[k]>h[k+1]]
for l,h in((3,7),(9,14),(16,30),(30,45),(45,60),(62,68),(70,76),(76,79)):
  q=(z>l)&(z<h)&(abs(y)>9.5)&(abs(x)<28); print(l,h,'side faces L',pkx(y[q&(y>0)],9.5,22,max(25,(q&(y>0)).sum()*.05)),'R',pkx(-y[q&(y<0)],9.5,22,max(25,(q&(y<0)).sum()*.05)))
  q=(z>l)&(z<h)&(abs(y)<14)&(abs(x)>26); print('    end faces -',pkx(-x[q&(x<0)],26,40,max(15,(q&(x<0)).sum()*.05)),'+',pkx(x[q&(x>0)],26,40,max(15,(q&(x>0)).sum()*.05)))
for ti,q in(('outer strips |y| 11.2-13',(abs(y)>11.2)&(abs(y)<13)&(abs(x)<28)),('|y|13-24',(abs(y)>13)&(abs(y)<24)&(abs(x)<33)),('|y|9.6-11',(abs(y)>9.6)&(abs(y)<11)&(abs(x)<26))):
  print(ti,pkx(z[q],-1,95,200))

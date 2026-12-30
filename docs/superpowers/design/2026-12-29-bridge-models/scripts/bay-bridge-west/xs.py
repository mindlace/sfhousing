import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from bb import *
o=decks()
f,ax=plt.subplots(2,3,figsize=(27,19)); ax=ax.ravel()
for a,(x0,x1,zl,ti) in zip(ax,[(-735,-700,(60,84),'midspan W2-W3'),(-560,-530,(62,92),'quarter span'),(200,230,(64,94),'near W4-W5'),(-1300,-1280,(44,64),'side span near W1'),(-1395,-1375,(40,62),'land span west of W1'),(1300,1330,(46,78),'side span W6-YBI')]):
  x,y,z,c=sl(x0,x1); m=(x0+x1)/2
  zd=np.interp(m,o['upper'][:,0],o['upper'][:,2]); g=np.interp(x,o['upper'][:,0],o['upper'][:,2])-zd
  den(a,y,z-g,(-16,16),zl,.06); a.set_title(f'{ti} X {x0}..{x1} (levelled to upper deck)')
  for k,col in(('upper','c'),('lower','lime')):
    q=[np.interp(m,o[k][:,0],o[k][:,j]) for j in(1,2,3,4)]; a.plot([q[0]-q[3],q[0]+q[2]],[q[1]]*2,col,lw=1); a.plot([q[0]-q[3],q[0]+q[2]],[q[1]-1.5]*2,col,lw=.6,ls=':')
  a.set_xticks(range(-16,17,2)); a.set_yticks(np.arange(*zl,2)); a.grid(alpha=.25)
plt.tight_layout();plt.savefig(D+'/xs.png',dpi=62)
f,ax=plt.subplots(5,1,figsize=(27,26))
for a,(x0,x1,zl,yl) in zip(ax,[(-620,-560,(64,90),(8,12)),(-620,-560,(64,90),(-12,-8)),(-1040,-960,(48,75),(8,12)),(40,120,(60,90),(8,13)),(-1420,-1330,(38,65),(8,13))]):
  x,y,z,c=sl(x0,x1); q=(y>yl[0])&(y<yl[1]); den(a,x[q],z[q],(x0,x1),zl,.1); a.set_title(f'side Y {yl}'); a.set_xticks(np.arange(x0,x1,5)); a.grid(alpha=.2)
  for k,col in(('upper','c'),('lower','lime')): a.plot(o[k][:,0],o[k][:,2],col,lw=.8); a.plot(o[k][:,0],o[k][:,2]-1.5,col,lw=.6,ls=':')
  a.set_xlim(x0,x1)
plt.tight_layout();plt.savefig(D+'/truss.png',dpi=62)

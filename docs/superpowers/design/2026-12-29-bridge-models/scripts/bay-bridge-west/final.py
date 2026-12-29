import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from bb import *
c=np.load(D+'/cable.npz'); rd=np.load(D+'/road.npz'); g=np.isfinite(rd['up']); road=lambda x:np.interp(x,rd['x'][g],rd['up'][g])
SP=[('SF side',-1439.5,-1083.8),('W2-W3',-1083.8,-379.3),('W3-W4',-379.3,-29.4),('W4-W5',29.4,379.3),('W5-W6',379.3,1083.7),('YB side',1083.7,1447)]
fits={}
for n,a,b in SP:
  L,R=c[n+'+1'],c[n+'-1']; o=[]
  for r in(L,R):
    top=r[:,2]+r[:,3]*1.0; A=np.polyfit(r[:,0],top,4); 
    for _ in range(5): e=top-np.polyval(A,r[:,0]); k=abs(e)<.15; A=np.polyfit(r[k,0],top[k],4)
    o.append((A,np.std(e[k]),k.sum()))
  al=np.r_[L,R]; t=al[:,2]+al[:,3]; P=np.polyfit(al[:,0],t,2)
  for _ in range(5): e=t-np.polyval(P,al[:,0]); k=abs(e)<.25; P=np.polyfit(al[k,0],t[k],2)
  vx=-P[1]/2/P[0]; fits[n]=P
  print(n,'TOP parabola %.5e (x%+.1f)^2 + %.2f'%(P[0],-vx,np.polyval(P,vx)),'rms %.3f max %.2f'%(np.std(e[k]),abs(e[k]).max()),'pts',int(al[:,4].sum()),'L-R mean %.2f'%np.mean(np.polyval(o[0][0],np.linspace(a+10,b-20,30))-np.polyval(o[1][0],np.linspace(a+10,b-20,30))),'at ends',round(float(np.polyval(P,a)),2),round(float(np.polyval(P,b)),2))
  xs=np.linspace(a,b,17)[1:-1]; print('  ',' '.join('%.0f:%.1f'%(x,np.mean([np.polyval(q[0],x) for q in o])) for x in xs))
o=decks(); f,ax=plt.subplots(3,1,figsize=(36,24))
for a,(lo,hi) in zip(ax,[(-1770,-640),(-690,440),(400,1600)]):
  x,y,z,cl=sl(lo,hi); q=(abs(y)<20)&(z<165); den(a,x[q],z[q],(lo,hi),(-3,165),.5)
  for k,col in(('upper','c'),('lower','lime')): a.plot(o[k][:,0],o[k][:,2],col,lw=1)
  for n,u,v in SP: X_=np.linspace(u,v,200); a.plot(X_,np.polyval(fits[n],X_)+3,'w--',lw=.8)
  a.set_xlim(lo,hi); a.set_ylim(-3,165); a.set_xticks(range(-1750 if lo<-1700 else int(np.ceil(lo/50)*50),hi,50)); a.grid(alpha=.2)
ax[0].set_title('side elevation, |Y|<20. cyan/green: deck lines drawn today; dashed white: cable parabolas lifted 3 m')
plt.tight_layout(); plt.savefig(D+'/elevation.png',dpi=50)

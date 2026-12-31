"""fig/bay-bridge-settled-*.png: the points, with the shapes of "Settled for the model" drawn over them."""
import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from sb import *
from PIL import Image
FIG=os.path.join(os.path.dirname(os.path.abspath(__file__)),'../../fig')
r=np.load(OUT+'/road.npz'); road=lambda t:np.interp(t,r['x'],r['up'])
def L(ax,*pts,c='#4fe3ff',w=1): p=np.array(pts,float); ax.plot(p[:,0],p[:,1],c=c,lw=w)
def box(ax,a,b,lo,hi,**k): L(ax,(a,lo),(b,lo),(b,hi),(a,hi),(a,lo),**k)
def save(n,t,axs):
  for a,s in zip(axs,t): a.set_title(s,fontsize=9)
  plt.tight_layout(); f=f'{FIG}/bay-bridge-settled-{n}.png'; plt.savefig(f,dpi=100); plt.close(); Image.open(f).convert('RGB').quantize(48).save(f,optimize=True); print(n,os.path.getsize(f)//1000,'kB')
cab=lambda t:1.01034e-4*(t+1570)**2+.168885*(t+1570)+32.7425
# 1 W1
f,ax=plt.subplots(1,2,figsize=(12,9)); x,y,z=sl(-1452,-1428); a=abs(y)
den(ax[0],x,z,(-1452,-1428),(2,64),.12,cap=60); den(ax[1],y[x<-1434],z[x<-1434],(-19,19),(2,64),.12,cap=60)
T=[(6.2,11,-1445.08,-1435.81,15.65),(11,14,-1444.37,-1436.17,15.33),(14,20,-1444.49,-1436.6,15.1),(20,30,-1444.32,-1436.7,15.02),(30,42,-1444.3,-1436.81,14.92),(42,46.4,-1444.28,-1436.51,14.85),(46.4,57.23,-1443.93,-1436.9,14.5)]
W=[(6.2,11,-1447,-1434.16,14.34),(11,14,-1446.6,-1434.46,14.03),(14,20,-1446.42,-1434.7,13.8),(20,30,-1446.31,-1434.81,13.71),(30,40.6,-1446.18,-1434.93,13.57)]
for l,h,p,q,o in T:
  box(ax[0],p,q,l,h)
  for s in (1,-1): box(ax[1],s*o,s*(7.28 if h<47 else 11.1),l,h)
for l,h,p,q,o in W: box(ax[0],p,q,l,h,c='#7dff9a')
t=np.linspace(-1452,-1443.3,20); ax[0].plot(t,cab(t),c='w',lw=1); L(ax[0],(-1443.3,55.7),(-1443,56.08),(-1441.5,56.28),(-1440.4,56.4),(-1438.5,56.18),c='w')
for s in (1,-1): box(ax[1],s*9.29,s*10.83,44,55,c='w')
box(ax[1],-9.29,9.29,50.87,52.1,c='w'); box(ax[1],-7.28,7.28,41.5,46.1,c='#ffd24f'); [ticks(b,2,4) for b in ax]
save('w1',('Pier W1 from the side (green: low wings, white: cable)','Pier W1 from the front (white: cable bent, yellow: cap beam, both from the drawing)'),ax)
# 2 Yerba Buena
f,ax=plt.subplots(2,1,figsize=(11,9)); x,y,z=sl(1425,1480); a=abs(y); q=(a>9.3)&(a<10.7); den(ax[0],x[q],z[q],(1436,1454),(52,58),.05,cap=30)
L(ax[0],(1444.4,54.2),(1444.4,56.32),(1445,56.27),(1446,56.16),(1446.5,56.03),(1447,55.85),(1447.5,55.6),(1448,55.28),(1448.5,54.95),(1449,54.51),(1449.5,54.34),(1450,54.1)); t=np.linspace(1436,1454,9); ax[0].plot(t,road(t),c='#7dff9a',lw=1); ticks(ax[0],1,1)
q=a>6; den(ax[1],x[q],z[q],(1425,1480),(22,58),.12,cap=40); L(ax[1],(.2496*24+1424.84,24),(.2496*41.85+1424.84,41.85),(1437.3,41.85),(1437.3,42.55),(1437.6,42.55),(1437.6,55.45),(1460,54.93),(1461.7,54.75),(1476.5,54.75),(1476.5,46)); ax[1].plot(np.linspace(1425,1480,9),road(np.linspace(1425,1480,9)),c='#7dff9a',lw=1); ticks(ax[1],5,4)
save('yerba-buena',('Yerba Buena: the hood where each cable ends, |Y| 9.3 to 10.7 (green: upper road)','The anchorage from the side, |Y| over 6'),ax)
# 3 land truss
f,ax=plt.subplots(2,1,figsize=(17,7.6)); x,y,z=sl(-1710,-1435); a=abs(y)
for b,(p,q0,lo,hi) in zip(ax,((-1710,-1572,2,58),(-1572,-1434,2,60))):
  q=(a>9.7)&(a<12.3); den(b,x[q],z[q],(p,q0),(lo,hi),.2,cap=25)
  N=[(-1703.66+9.605*k,k%2) for k in range(13)]+[(-1578.8,1),(-1569.0,1)]+[(-1559.31+9.604*k,k%2) for k in range(13)]
  pt=lambda n,o:(n[0],road(n[0])+(.55 if o else -10.95)); w=.6
  for n,m in zip(N,N[1:]):
    if n[1]!=m[1]: L(b,pt(n,n[1]),pt(m,m[1]),w=w)
    else: L(b,pt(n,1),pt(m,0),w=w); L(b,pt(n,0),pt(m,1),w=w)
  for n in N: L(b,pt(n,0),pt(n,1),w=w)
  xs=[n[0] for n in N]
  for v in (.1,1.25,-10.38,-11.5): L(b,*[(t,road(t)+v) for t in xs],w=w)
  for c,f0,s0 in ((-1588.3,7.55,38),(-1559.1,8.35,38.8)): box(b,c-.83,c+.83,f0,s0,c='#7dff9a')
  L(b,(-1588.3,22.7),(-1559.1,38.05),c='#7dff9a'); L(b,(-1588.3,37.2),(-1559.1,23.7),c='#7dff9a')
  t=np.linspace(-1694,-1443,99); b.plot(t,cab(t)-.37,c='w',lw=.8); b.set_xlim(p,q0); ticks(b,10,10)
save('land',('The land trusses, the steel tower (green) and the cable (white), |Y| 9.7 to 12.3: San Francisco anchorage to the steel tower','The steel tower to pier W1'),ax)
# 4 San Francisco anchorage
f,ax=plt.subplots(1,2,figsize=(14,7.6),width_ratios=(1.25,1)); x,y,z=sl(-1755,-1685); a=abs(y); q=a>6.5; den(ax[0],x[q],z[q],(-1755,-1688),(3,52),.12,cap=40)
L(ax[0],(-1693.22,5),(-1693.22,11.45),(-1694.1,12),(-1694.6,14.85),(-1695.5,14.85),(-1696.28,16.5),(-1702.3,34.58),(-1705,34.58),(-1705,45.9),(-1730,45.75),(-1730.6,48.6),(-1746,48.15),(-1747.4,48.1),(-1747.4,5)); 
for p,q0 in ((-1727.8,-1722.6),(-1721,-1716.4),(-1714.6,-1710.1)): box(ax[0],p,q0,38.95,43.9,c='#ffd24f')
t=np.linspace(-1696,-1688,9); ax[0].plot(t,cab(t)-.37,c='w',lw=1); ticks(ax[0],5,4)
q=(x>-1729)&(x<-1692); den(ax[1],y[q],z[q],(-18,18),(3,52),.12,cap=40)
for l,h,o in ((5,11.45,14.88),(11.5,14.85,14.54),(15.85,20,14),(20,25,13.88),(25,30,13.74),(30,34,13.62),(34.8,37.6,13.42),(39.2,45.9,13)): [L(ax[1],(s*o,l),(s*o,h)) for s in (1,-1)]
for l,h,i,o in ((5,11.45,6.2,13.97),(15.85,25,7.3,13.03),(25,34.58,7.7,12.7)): [box(ax[1],s*i,s*o,l,h,c='#7dff9a') for s in (1,-1)]
ticks(ax[1],2,4); save('san-francisco',('San Francisco anchorage from the side (yellow: openings between the roads)','From the front (green: the two leaning buttresses)'),ax)
# 5 tower top
f,ax=plt.subplots(1,2,figsize=(14,7),width_ratios=(1.75,1)); c,t0=1083.55,136.8; x,y,z=sl(c-14,c+14); dx=x-c; h=z-t0; q=abs(dx)<3.4; den(ax[0],y[q],h[q],(-14,14),(-6,10),.06,cap=25); q=abs(y)>8; den(ax[1],dx[q],h[q],(-8,8),(-6,10),.06,cap=25)
for s in (1,-1):
  L(ax[0],(s*7.9,1.3),(s*7.9,5.6),(s*8.75,5.65),(s*8.75,6.53),(s*11.15,6.53),(s*11.15,5.55),(s*11.93,5.33),(s*11.93,1.3)); box(ax[0],s*3.9,s*5.1,2.2,4.75,c='#7dff9a')
  L(ax[1],(s*2.4,-6),(s*2.4,6.17),(s*1.6,6.53),(0,6.53)); L(ax[1],(s*2.4,3.55),(s*3.5,3.2),(s*3.5,1.2),c='w')
box(ax[0],-7.9,7.9,-1.15,1.3); box(ax[0],-7.9,7.9,1.3,2.2,c='#7dff9a'); box(ax[0],-7.9,7.9,4.75,5.65,c='#7dff9a'); box(ax[0],-.95,.95,1.3,7.57,c='#7dff9a'); ticks(ax[0],1,1); ticks(ax[1],1,1)
save('tower-top',('W6: the top, heights from the leg-top walkway at 136.8 (green: girders, posts, beacon pillar)','From the side, |Y| over 8 (white: cable covers)'),ax)
# 6 piers and W4 in plan
f,ax=plt.subplots(1,3,figsize=(15,8.4)); 
for b,c,hx,hy,cx,cy,rim in ((ax[0],-1083.7,7.55,18.25,3.66,16.11,None),(ax[1],-379.4,7.85,18.83,3.7,16.42,((-16.55,0),(-16.6,18),(-15.8,20),(-14.4,22),(-11.7,24),(-8.45,26),(-5.1,28),(0,28.8),(5.1,28),(8.5,26),(11.7,24),(14.5,22),(15.85,20),(16.8,18),(16.85,0)))):
  x,y,z=sl(c-20,c+20); q=(z>4.6)&(z<12.4); den(b,x[q]-c,y[q],(-20,20),(-31,31),.14,cap=12)
  o=[(-hx,0),(-hx,cy),(-cx,hy),(cx,hy),(hx,cy),(hx,0)]; [L(b,*[(p,s*q0) for p,q0 in o]) for s in (1,-1)]
  if rim: [L(b,*[(p,s*q0) for p,q0 in rim],c='#7dff9a') for s in (1,-1)]
  ticks(b,4,4)
x,y,z=sl(-40,40); q=((z>4.5)&(z<8)&(abs(x)<37))|((z>31)&(z<40)); den(ax[2],y[q],x[q],(-25,25),(-40,40),.14,cap=12)
for s in (1,-1):
  for u in (1,-1): L(ax[2],(0,s*26.65),(u*6,s*26.65),(u*6,s*28.18),(u*12.13,s*28.18),(u*12.13,s*22.75),(u*12.43,s*22.75),(u*12.43,0)); th=np.linspace(0,np.pi/2,20); ax[2].plot(np.r_[0,u*(15.6+6.1*np.sin(th)),u*21.7],np.r_[s*36,s*(29.9+6.1*np.cos(th)),0],c='#7dff9a',lw=1)
ticks(ax[2],5,5); save('piers',('Pier W2 in plan (z 4.6 to 12.4)','Pier W3 in plan (green: base rim)','W4 in plan, Y across (z 31 to 40, and its base)'),ax)
# W5's corner cut
for c in (-379.4,379.35,1083.55):
  x,y,z=sl(c-9,c+9); a=abs(y); d=abs(x-c); q=(z>7.7)&(z<9.9)&(a>14)&(a<20.2); print(c,'corner: |dx| by |y|',[(yy,round(float(np.percentile(d[q&(abs(a-yy)<.12)],95)),2)) for yy in np.arange(15,20,.5) if (q&(abs(a-yy)<.12)).sum()>5])

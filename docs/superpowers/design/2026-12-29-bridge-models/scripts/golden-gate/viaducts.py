"""The Golden Gate's two viaducts, measured. `viaducts.py <outDir>` reads the scan and the drawn decks,
prints every number of GG section 5c and draws its pictures into outDir. Heights are NAVD88 metres."""
import json,os,sys
from concurrent.futures import ThreadPoolExecutor
HERE=os.path.dirname(os.path.abspath(__file__)); ROOT=os.path.abspath(os.path.join(HERE,*['..']*6))
sys.path.insert(0,os.path.join(ROOT,'pipeline/lidar-raster'))
import numpy as np, laspy
from pyproj import Transformer
from scipy.interpolate import UnivariateSpline
from scipy.spatial import cKDTree
from sfh_lidar.ept import Ept
OUT=os.path.abspath(sys.argv[1]); os.makedirs(OUT,exist_ok=True)
CACHE=os.path.expanduser('~/.cache/sfhousing')
URL='https://s3-us-west-2.amazonaws.com/usgs-lidar-public/CA_SanFrancisco_1_B23/ept.json'
REACH=75
ENDS=dict(south=(-1310,-1080),north=(1070,1310))

# --- GG's frame: x north along the axis (u), y west (v)
PROJ='+proj=aeqd +lat_0=37.8197541 +lon_0=-122.4785486 +ellps=WGS84'; TURN=np.radians(95.2947)
def turn(x,y): return x*np.cos(TURN)+y*np.sin(TURN), -x*np.sin(TURN)+y*np.cos(TURN)
def unturn(u,v): return u*np.cos(TURN)-v*np.sin(TURN), u*np.sin(TURN)+v*np.cos(TURN)
from_ept=Transformer.from_crs('EPSG:3857',PROJ,always_xy=True); to_ept=Transformer.from_crs(PROJ,'EPSG:3857',always_xy=True)
from_ll=Transformer.from_crs('EPSG:4326',PROJ,always_xy=True)

# --- the drawn decks: the two carriageways of the bridge
def drawn_roads():
  lock=json.load(open(os.path.join(ROOT,'pipeline/sources.lock.json')))
  file=next(f for s in lock['sources'] if s['id']=='bridge-decks' for f in s['files'] if f['name'].endswith('/decks.json'))
  roads=[]
  for d in json.load(open(os.path.join(CACHE,'raw',file['sha256']))):
    if d.get('structure')=='golden-gate-bridge' and d['paint']=='highway':
      s=np.array(d['stations'],float); u,v=turn(*from_ll.transform(s[:,0],s[:,1])); roads.append(np.c_[u,v,s[:,2:]])
  return sorted(roads,key=lambda r:-np.interp(0,r[:,0],r[:,1]))  # west first
WEST,EAST=drawn_roads()

# --- the drawn deck's centre line: midway between its outer edges, the west one of the west
# carriageway and the east one of the east. In the north the drawn sides are cut back for a stretch
# beside the walks, and flared at the pylons; a width outside FULL is taken from its neighbours.
FULL=dict(south=((6.5,8.8),(8,9.9)),north=((6.7,9),(9,11)))
def edge(road,side,full,lo,hi):
  r=road[(road[:,0]>lo-50)&(road[:,0]<hi+50)]; way=np.gradient(r[:,:2],axis=0); way/=np.hypot(*way.T)[:,None]
  wide=r[:,3 if side>0 else 4]; k=(wide>=full[0])&(wide<=full[1]); wide=np.interp(r[:,0],r[k,0],wide[k])
  return np.c_[r[:,0]-side*way[:,1]*wide,r[:,1]+side*way[:,0]*wide]
def resample(p,step=.5):
  s=np.r_[0,np.cumsum(np.hypot(*np.diff(p,axis=0).T))]; q=np.arange(0,s[-1],step); return np.c_[np.interp(q,s,p[:,0]),np.interp(q,s,p[:,1])]
class Line:
  """The centre line, smooth through the stations' chords; a place on it is given by its u."""
  def __init__(self,end):
    lo,hi=ENDS[end]; w,e=(resample(edge(r,side,full,lo,hi)) for r,side,full in zip((WEST,EAST),(1,-1),FULL[end]))
    _,near=cKDTree(e).query(w); inside=(near>0)&(near<len(e)-1); m=((w+e[near])/2)[inside]; m=m[np.argsort(m[:,0])]
    m=m[np.r_[True,np.diff(m[:,0])>1e-6]]; fit=UnivariateSpline(m[:,0],m[:,1],k=4,s=len(m)*.04**2)
    self.raw=m; self.off=float(np.abs(fit(m[:,0])-m[:,1]).max())
    self.u=np.arange(max(lo-20,m[0,0]),min(hi+20,m[-1,0]),.1); self.v=fit(self.u)
    self.z=(np.interp(self.u,WEST[:,0],WEST[:,2])+np.interp(self.u,EAST[:,0],EAST[:,2]))/2
    self.slope=fit.derivative()(self.u); self.s=np.r_[0,np.cumsum(np.hypot(np.diff(self.u),np.diff(self.v)))]
    self.tree=cKDTree(np.c_[self.u,self.v])
  def at(self,u,across=0):
    v,k=np.interp(u,self.u,self.v),np.interp(u,self.u,self.slope); long=np.hypot(1,k); return u-across*k/long,v+across/long
  def road(self,u): return np.interp(u,self.u,self.z)
  def along(self,u): return np.interp(u,self.u,self.s)
  def u_of(self,s): return np.interp(s,self.s,self.u)
  def place(self,u,v):
    """[u on the line, offset to the west]"""
    _,i=self.tree.query(np.c_[u,v],workers=8); k=self.slope[i]; long=np.hypot(1,k); du,dv=u-self.u[i],v-self.v[i]
    return self.u_of(self.s[i]+(du+k*dv)/long),(dv-k*du)/long
LINES={end:Line(end) for end in ENDS}

# --- the scan
def read(end):
  line=LINES[end]; e=Ept(URL,os.path.join(CACHE,'ept')); lo,hi=ENDS[end]; keys=set()
  for u in np.arange(lo,hi+1,40):
    x,y=unturn(*line.at(np.clip(u,line.u[0],line.u[-1]))); X,Y=to_ept.transform([x-105,x+105],[y-105,y+105])
    keys|={k for k,_ in e.nodes_for((X[0],Y[0],X[1],Y[1]))}
  def one(k):
    l=laspy.read(e.node_path(k)); u,v=turn(*from_ept.transform(np.asarray(l.x),np.asarray(l.y))); m=(u>lo)&(u<hi)
    if not m.any(): return None
    u,v=u[m],v[m]; q,a=line.place(u,v); r=np.hypot(*(np.array(line.at(q))-(u,v))); k=r<REACH
    return np.c_[u,v,np.asarray(l.z)[m],q,a,np.asarray(l.classification)[m]][k]
  with ThreadPoolExecutor(8) as pool: p=np.concatenate([x for x in pool.map(one,sorted(keys)) if x is not None])
  return dict(u=p[:,0],v=p[:,1],z=p[:,2],q=p[:,3],a=p[:,4],c=p[:,5].astype('u1'),h=p[:,2]-line.road(p[:,3]))
P={end:read(end) for end in ENDS}

print('FRAME: class 17 within 5 m of the centre line, height over the drawn road')
for end,p in P.items():
  m=(p['c']==17)&(abs(p['a'])<5); h=p['h'][m]
  print(f"  {end}: {len(p['z'])} points, {m.sum()} of them; median {np.median(h):+.3f}, 5th to 95th {np.percentile(h,5):+.2f} {np.percentile(h,95):+.2f}; line off the edges' middle by {LINES[end].off:.2f} at most")

# --- measuring
def faces(x,res=.05,share=.3):
  """where the points of a flat or sharp-edged thing begin and end"""
  h,e=np.histogram(x,np.arange(x.min()-.2,x.max()+.3,res)); h=np.convolve(h,np.ones(3)/3,'same')
  i=np.flatnonzero(h>share*np.sort(h)[-4:].mean()); return e[i[0]],e[i[-1]+1]
def frame(p,a,b):
  """[along a to b, to the west of that line]"""
  a,b=np.array(a),np.array(b); L=np.hypot(*(b-a)); c=(b-a)/L; u,v=p['u']-a[0],p['v']-a[1]; return u*c[0]+v*c[1],v*c[0]-u*c[1],L
def two(x): return ' '.join(f'{v:.2f}' for v in x)
def chord(p,u0,u1,near,low,high):
  """straight line through a chord seen from above: its middle at u0 and u1, its width, its points"""
  m=(p['u']>u0)&(p['u']<u1)&(abs(p['a']-near)<1.3)&(p['h']>low)&(p['h']<high); u,v=p['u'][m],p['v'][m]; k=np.polyfit(u,v,1)
  for _ in range(15):
    r=v-np.polyval(k,u); f=faces(r); near_=abs(r-sum(f)/2)<(f[1]-f[0])/2+.05; k=np.polyfit(u[near_],v[near_],1)
  r=(v-np.polyval(k,u))/np.hypot(1,k[0]); f=faces(r); mid=sum(f)/2*np.hypot(1,k[0]); return [(u0,np.polyval(k,u0)+mid),(u1,np.polyval(k,u1)+mid)],f[1]-f[0],int(near_.sum()),np.degrees(np.arctan(k[0]))
def off(end,q): return float(LINES[end].place(np.array([q[0]]),np.array([q[1]]))[1][0])
def on(end,q): return float(LINES[end].place(np.array([q[0]]),np.array([q[1]]))[0][0])
def show_chord(end,label,*a):
  ends,wide,n,turn_=chord(P[end],*a); print(f'  {label}: middle ({two(ends[0])}) to ({two(ends[1])}), offset {off(end,ends[0]):.2f} to {off(end,ends[1]):.2f}, {wide:.2f} wide, bears {turn_:.1f}, {n} points'); return ends
def layer(p,m,low,high,label,share=.25):
  h=p['h'][m&(p['h']>low)&(p['h']<high)]; f=faces(h,share=share); print(f'  {label}: densest {np.median(h[(h>f[0])&(h<f[1])]):.2f} ({f[0]:.2f} to {f[1]:.2f}), 2nd to 98th {np.percentile(h,2):.2f} {np.percentile(h,98):.2f}, {len(h)} points')

def outer_face(p,label,ends,wide,low,high,share=.12):
  """how far up and down the outer 0.15 of a chord shows: its last height is the underside"""
  (u0,v0),(u1,v1)=sorted(ends); k=(v1-v0)/(u1-u0); y=(p['v']-v0-k*(p['u']-u0))/np.hypot(1,k)-wide/2; m=(p['u']>u0)&(p['u']<u1)&(y>-.15)&(y<.12); layer(p,m,low,high,label,share)
def width(x,label):
  """a face or bar seen square on: where its points fall to half"""
  h,e=np.histogram(x,np.arange(-.8,.825,.05)); h=np.convolve(h,np.ones(3)/3,'same'); i=np.flatnonzero(h>.5*np.sort(h)[-5:].mean()); print(f'  {label}: {e[i[-1]+1]-e[i[0]]:.2f}, {int(((x>e[i[0]])&(x<e[i[-1]+1])).sum())} points')
S,N=P['south'],P['north']
print('\nCENTRE LINE (u v road)')
for end,us in dict(south=range(-1300,-1099,20),north=range(1100,1301,20)).items(): print('  '+' | '.join(f'{u} {LINES[end].at(u)[1]:.2f} {LINES[end].road(u):.2f}' for u in us))
for end in ENDS:
  for r,side,full in zip((WEST,EAST),('west','east'),FULL[end]):
    lo,hi=ENDS[end]; w=r[:,3 if side=='west' else 4]; k=(r[:,0]>lo)&(r[:,0]<hi)&((w<full[0])|(w>full[1])); u=r[k,0]
    print(f'  {end}, {side} side, width not used at u '+(', '.join(f'{g[0]:.0f} to {g[-1]:.0f}' for g in np.split(u,np.flatnonzero(np.diff(u)>25)+1)) if len(u) else 'none'))
for end,us in dict(south=range(-1300,-1099,20),north=range(1100,1301,20)).items(): d=[LINES[end].at(u)[1]-np.interp(u,*LINES[end].raw.T) for u in us]; print(f"  {end}, the rows off the drawn edges' middle by {max(map(abs,d)):.2f} at most")
print('  the outer rail, west and east, from it (1.2 to 1.8 over the road):')
for end,p in P.items():
  r=[]
  for u in range(ENDS[end][0]+30,ENDS[end][1]-10,40):
    x=[]
    for side in (1,-1):
      a=p['a'][(abs(p['q']-u)<10)&(p['a']*side>12)&(p['a']*side<16)&(p['h']>1.2)&(p['h']<1.8)]; x.append(np.median(a) if len(a)>30 else np.nan)
    r.append(f'{u} {x[0]:.2f} {x[1]:.2f}')
  print('  '+' | '.join(r))

# --- the south legs. Each is a trapezoid in plan: frame origin, bearing, half the legs' reach along
print('\nSOUTH LEGS (outer corners, then the legs\' own centres)')
POST=.8  # a leg's width both ways, read below
SOUTH=dict(A=((-1142.1,-.35),5.3,((30.3,35.6),(37.2,43.4)),((29.1,29.6),(36.2,36.8),(43.5,44))),B=((-1187.3,-6.8),13.2,((30.3,35.2),(37,42),(43.8,49)),((29.1,29.6),(35.8,36.3),(42.5,43))))
CENTRES={}
for name,(o,turn_,clear,cross) in SOUTH.items():
  c,k=np.cos(np.radians(turn_)),np.sin(np.radians(turn_)); du,dv=S['u']-o[0],S['v']-o[1]; x,y,z=du*c+dv*k,dv*c-du*k,S['z']; free=np.zeros(len(z),bool)
  for a,b in clear: free|=(z>a)&(z<b)
  member=(abs(x)<2.4)&(y>8)&(y<10.2)
  for a,b in cross: print(f'  {name} west cross-member top at {np.median(z[member&(z>a)&(z<b)]):.2f}, {(member&(z>a)&(z<b)).sum()} points; east {np.median(z[(abs(x)<2)&(abs(y+9.2)<.8)&(z>a)&(z<b)]):.2f}, {((abs(x)<2)&(abs(y+9.2)<.8)&(z>a)&(z<b)).sum()}')
  CENTRES[name]={}
  for a,b in zip([c_[1] for c_ in cross],[c_[0] for c_ in cross[1:]]+[49.4] if name=='B' else [c_[0] for c_ in cross[1:]]):
    m=(abs(x)<3.2)&(y>8)&(y<10.2)&(z>a+.3)&(z<b-.3); near=m&(abs(x)<.35); print(f'  {name} west X bars between {a} and {b}: {m.sum()} points, crossing at {np.median(z[near]):.1f}')
  for tag,sx,sy,lo,hi in (('SW',-1,1,3.6,5.2),('NW',1,1,3.8,5.4),('SE',-1,-1,2.7,4.1),('NE',1,-1,2.3,3.7)):
    m=free&(x*sx>lo)&(x*sx<hi)&(y*sy>8.4)&(y*sy<10.2); ax,ay=x[m]*sx,y[m]*sy; fx,fy=np.percentile(ax,97),np.percentile(ay,95)
    edge_=abs(ax-fx)<.25; lean=np.polyfit(z[m][edge_],ax[edge_],1)[0]*10 if edge_.sum()>8 else np.nan; face_=abs(ay-fy)<.25; leany=np.polyfit(z[m][face_],ay[face_],1)[0]*10 if face_.sum()>8 else np.nan
    q=lambda X,Y:(o[0]+X*c-Y*k,o[1]+X*k+Y*c); corner,mid=q(sx*fx,sy*fy),q(sx*(fx-POST/2),sy*(fy-POST/2)); CENTRES[name][tag]=mid
    print(f'  {name} {tag}: corner ({two(corner)}), centre ({two(mid)}) on the line u {on("south",mid):.2f} offset {off("south",mid):.2f}; {m.sum()} points z {z[m].min():.1f} to {z[m].max():.1f}, {np.percentile(ax,3):.2f} to {fx:.2f} along, leans outwards {lean:.2f} along and {leany:.2f} across in 10 m')
  g=CENTRES[name]; print(f'  {name} west side bears {np.degrees(np.arctan2(g["NW"][1]-g["SW"][1],g["NW"][0]-g["SW"][0])):.1f}, east side {np.degrees(np.arctan2(g["NE"][1]-g["SE"][1],g["NE"][0]-g["SE"][0])):.1f}, by the centres')
  for a,b in cross[1:]: m=(abs(x)<2.4)&(y>8.2)&(y<10.2)&(z>a-.2)&(z<b+.2); f=np.percentile(z[m],[3,97]); print(f'  {name} west cross-member at {np.median(z[m]):.1f}: seen from z {f[0]:.2f} to {f[1]:.2f}, {m.sum()} points')
  lo,hi=cross[0][1]+.4,cross[1][0]-.7; m=(abs(x)>.6)&(abs(x)<3.3)&(y>8.2)&(y<10.2)&(z>lo)&(z<hi); d=[]
  for way in (1,-1):
    fits=[(z[m]-z0-way*slope*x[m])/np.hypot(1,slope) for slope in np.arange(.7,1,.02) for z0 in np.arange(32.3,33.4,.05)]; d.append(max(fits,key=lambda f:(abs(f)<.12).sum()))
  width(np.concatenate(d),f'{name} west X bars, lowest pair, how wide')
  t=(abs(x)<7)&(y>10.6)&(y<12.5)&(z>26.5)&(z<29); foot=(abs(abs(x)-4.4)<1)&(abs(y-9.4)<1.2)&(z>28)&(z<29.1); print(f'  {name} stands on {np.median(z[t]):.2f} ({t.sum()} points), its footing\'s top {np.median(z[foot]):.2f} ({foot.sum()})')
m=(S['q']>-1191)&(S['q']<-1185)&(abs(S['a']-9.4)<.7); layer(S,m,-11.6,-10.7,'B west, top cross-member against the road');
m=(abs(S['a']-9.4)<.7)&(S['q']>-1185)&(S['q']<-1181); layer(S,m,-10.7,-9.7,'B west, the shoe between leg and chord',.1)

# the third: its west side by its two cross-members, its south leg, the footings
low=(S['z']>42.1)&(S['z']<42.8); top=(S['z']>47.1)&(S['z']<47.7); m=(low|top)&(S['q']>-1247.6)&(S['q']<-1243.2)&(S['a']>9.4)&(S['a']<10.9)
k=np.polyfit(S['u'][m],S['v'][m],1); r=(S['v'][m]-np.polyval(k,S['u'][m]))/np.hypot(1,k[0]); turn_=np.arctan(k[0]); c,s_=np.cos(turn_),np.sin(turn_); o=(-1244.6,np.polyval(k,-1244.6)+faces(r)[1]*np.hypot(1,k[0]))
du,dv=S['u']-o[0],S['v']-o[1]; x,y,z=du*c+dv*s_,dv*c-du*s_,S['z']
print(f'  C west side bears {np.degrees(turn_):.1f} ({m.sum()} points), cross-members\' tops {np.median(z[m&low]):.2f} ({(m&low).sum()}) and {np.median(z[m&top]):.2f} ({(m&top).sum()})')
d1=(x>-8)&(x<-2.9)&(abs(y+.4)<.6)&(z>42.7)&(z<47.1); rise=lambda s:abs((z-45.02)-s*.66*(x+4.4))<.45
a1,a2=[np.polyfit(x[d1&rise(s)],z[d1&rise(s)],1) for s in (1,-1)]; mid=(a2[1]-a1[1])/(a1[0]-a2[0]); print(f'  C west X bars cross at {mid:.2f} along from u {o[0]}, z {np.polyval(a1,mid):.2f} ({(d1&(rise(1)|rise(-1))).sum()} points)')
post=(abs(x+8.75)<.9)&(y>-1)&(y<.3)&(((z>43.6)&(z<46.6))|((z>48)&(z<52.6))); f=np.percentile(x[post],[3,97]); print(f'  C south-west leg: {two(f)} along, {post.sum()} points, z {z[post].min():.1f} to {z[post].max():.1f}')
bar=(x>-5.8)&(x<-1.3)&(y>-1.3)&(y<.35)&(z>48.3)&(z<53)&(abs(z-48.75+.87*(x+1.5))<.5); g=np.polyfit(x[bar],z[bar],1); print(f'  C, over its west side: a bar rising to the south, {bar.sum()} points, from ({x[bar].max():.1f}, z {np.polyval(g,x[bar].max()):.1f}) to ({x[bar].min():.1f}, z {np.polyval(g,x[bar].min()):.1f}), slope {-g[0]:.2f}; off that bar at the bottom chord\'s height {((x>-7.8)&(x<-3)&(y>-1.3)&(y<.35)&(z>49)&(z<50.2)&~bar).sum()} points')
half=mid-(f[0]+POST/2); q=lambda X,Y:(o[0]+X*c-Y*s_,o[1]+X*s_+Y*c); CENTRES['C']=dict(SW=q(mid-half,-POST/2),NW=q(mid+half,-POST/2))
for tag,X in (('north-west',(-1.8,1.6)),('south-west',(-10.8,-7.4))):
  t=(x>X[0])&(x<X[1])&(y>-1.4)&(y<.7)&(z>41)&(z<42.05); print(f'  C {tag} footing: {two(np.percentile(x[t],[2,98]))} along, {two(np.percentile(y[t],[2,98]))} across, top {np.percentile(z[t],90):.2f}, {t.sum()} points')
across=np.mean([np.hypot(*(np.array(CENTRES[b]['SW'])+CENTRES[b]['NW']-CENTRES[b]['SE']-CENTRES[b]['NE'])/2) for b in 'AB']); inner=np.mean([np.hypot(*(np.array(CENTRES[b]['NE'])-CENTRES[b]['SE'])) for b in 'AB'])
print(f'  A and B: west to east legs {across:.2f}, west pair {np.mean([np.hypot(*(np.array(CENTRES[b]["NW"])-CENTRES[b]["SW"])) for b in "AB"]):.2f} apart, east pair {inner:.2f}')
feet=[]
for tag,X in (('SE',(-9.6,-7)),('NE',(-3,-.4))):
  t=(x>X[0])&(x<X[1])&(y>-20.1)&(y<-18.9)&(z>41.3)&(z<42); f=np.percentile(x[t],[2,98]); feet.append(sum(f)/2); print(f'  C {tag} footing: {two(f)} along, seen {two(np.percentile(y[t],[2,98]))} across, top {np.median(z[t]):.2f}, {t.sum()} points')
CENTRES['C'].update(SE=q(feet[0],-POST/2-across),NE=q(feet[1],-POST/2-across))
for tag,p in CENTRES['C'].items():
  sx=1 if tag[0]=='N' else -1; X=[(p[0]-o[0])*c+(p[1]-o[1])*s_+sx*POST/2,(p[1]-o[1])*c-(p[0]-o[0])*s_+(POST/2 if tag[1]=='W' else -POST/2)]
  print(f'  C {tag}: corner ({two(q(*X))}), centre ({two(p)}) on the line u {on("south",p):.2f} offset {off("south",p):.2f}')
t=(x>-7.5)&(x<-2)&(y>-1)&(y<2)&(z>39)&(z<40.6); e_=(x>-7)&(x<-3)&(y>-20)&(y<-17)&(z>39)&(z<40.8); print(f'  C ground west {np.median(z[t]):.2f} ({t.sum()} points), east {np.median(z[e_]):.2f} ({e_.sum()})')

# --- the south truss
print('\nSOUTH TRUSS (heights against the road at the centre line)')
WEST_CHORD={}
for a in (('west bottom chord, S1 to A',-1119,-1102.5,9.35,-9.4,-8.5),('west bottom chord, A to B',-1182.5,-1176,9.3,-9.4,-8.5),('west bottom chord, over B',-1191,-1185.5,9.4,-9.4,-8.5),('west bottom chord, B to C',-1239,-1194.5,9.4,-9.45,-8.6)):
  ends=show_chord('south',*a); wide=chord(S,*a[1:])[1]; WEST_CHORD[a[0]]=(ends,wide); outer_face(S,'  its outer face, heights',ends,wide,-9.8,-8.3)
ends,wide=WEST_CHORD['west bottom chord, B to C']; (u0,v0),(u1,v1)=ends; k=(v1-v0)/(u1-u0); print('  B to C, from the outer face in, points seen (5th and 95th): '+', '.join(f'u {a} to {b} {two(np.percentile(y[(S["u"]>a)&(S["u"]<b)&(S["h"]>-9.45)&(S["h"]<-8.6)&(abs(y)<1.2)],[5,95]))}' for y in [wide/2-(S['v']-v0-k*(S['u']-u0))/np.hypot(1,k)] for a,b in ((-1239,-1230),(-1230,-1216),(-1216,-1209),(-1209,-1202),(-1202,-1194.5))))
m=(abs(S['q']+1267.7)<1)&(abs(S['a']-10.3)<1)&(S['h']>-11.4)&(S['h']<-5); print(f'  the next support, west: {m.sum()} points at u {np.median(S["q"][m]):.1f} on the line, {np.median(S["a"][m]):.1f} west, z {S["z"][m].min():.1f} to {S["z"][m].max():.1f}')
w=lambda a,b:(S['q']>a)&(S['q']<b)&(abs(S['a']-9.35)<.75)
layer(S,w(-1119,-1103),-9.8,-8.45,'west bottom chord, top, S1 to A'); layer(S,w(-1237,-1195),-9.8,-8.6,'west bottom chord, top, B to C')
for side,name in ((1,'west'),(-1,'east')):
  for low_,high_,what in ((-1.6,-1,'line at -1.3'),(-4.8,-3.4,'line at -4')):
    m=(S['q']>-1238)&(S['q']<-1103)&(S['a']*side>7.4)&(S['a']*side<10.2)&(S['h']>low_)&(S['h']<high_); a=S['a'][m]*side; print(f'  {name}, {what}: {m.sum()} points at {np.median(S["h"][m]):.2f}, offsets {two(np.percentile(a,[5,50,95]))}')
m=(S['q']>-1237)&(S['q']<-1103)&(S['a']<-8.3)&(S['a']>-10.3)&(S['h']>-9.8)&(S['h']<-8.4); print(f'  east bottom chord: {m.sum()} points')
m=(S['q']>-1119)&(S['q']<-1103)&(abs(S['a']-9.35)<.6)&(S['h']>-8.45)&(S['h']<-7.9); t=S['q'][m]; print(f'  west joints over the chord between S1 and A: {m.sum()} points at u {np.round(np.sort(t),1).tolist()}')
# the west truss's joints: on the chord as read, its outer face less half the full width, beside each leg
WIDE=.95; PANEL=7.62
def middle(label):
  ((u0,v0),(u1,v1)),wide=WEST_CHORD['west bottom chord, '+label]; k=(v1-v0)/(u1-u0); return lambda u:v0+k*(u-u0)+(wide-WIDE)/2*np.hypot(1,k),k
def beside(leg,label): f,k=middle(label); u=(leg[0]+k*(leg[1]-f(0)))/(1+k*k); return np.array((u,f(u)))
A,B,C=(CENTRES[t] for t in 'ABC'); on_chord=dict(an=beside(A['NW'],'S1 to A'),bn=beside(B['NW'],'over B'),bs=beside(B['SW'],'over B'),cn=beside(C['NW'],'B to C')); stand={t:float(np.hypot(*(on_chord[t]-leg))) for t,leg in dict(an=A['NW'],bn=B['NW'],bs=B['SW'],cn=C['NW']).items()}
print('  west chord outside the centres of its legs by: '+', '.join(f'{t} {d:.2f}' for t,d in zip(('A north','B north','B south','C north'),stand.values())))
across=np.array(A['NW'])-A['SW']; across=np.array((-across[1],across[0]))/np.hypot(*across); on_chord['as']=np.array(A['SW'])+across*np.mean(list(stand.values()))
f,_=middle('A to B'); g=lambda u:np.interp(u,[on_chord['bn'][0],on_chord['as'][0]],[on_chord['bn'][1],on_chord['as'][1]]); print(f'  A south is not read, set {np.mean(list(stand.values())):.2f} outside; the joints\' line from there to B is then {f(-1179.25)-g(-1179.25):.2f} off the chord read at u -1179.25')
f,_=middle('B to C'); print(f'  the B to C chord as read passes B\'s south joint at {f(on_chord["bs"][0])-on_chord["bs"][1]:.2f} from it')
END=(A['NW'][0]+5*PANEL,float(middle('S1 to A')[0](A['NW'][0]+5*PANEL)))  # 38.10 m on the drawing, not read
for name,i in (('west',0),('east',1)):
  t='W' if i==0 else 'E'; ends=[END,on_chord['an'],on_chord['as'],on_chord['bn'],on_chord['bs'],on_chord['cn'],C['SW']] if i==0 else [(END[0],-9.33),A['NE'],A['SE'],B['NE'],B['SE'],C['NE'],C['SE']]
  print(f'  {name} joints, spans S1-A, A, A-B, B, B-C, C:')
  for a,b,parts in zip(ends[:-1],ends[1:],(5,1,5,1,7,1)):
    a,b=np.array(a),np.array(b); print(f'    {np.hypot(*(b-a)):.2f} long, {parts} panels of {np.hypot(*(b-a))/parts:.2f}: '+' '.join(f'({j[0]:.2f} {j[1]:.2f} | {on("south",j):.2f} {off("south",j):.2f})' for j in (a+(b-a)*np.arange(parts+1)[:,None]/parts)))

# --- the north legs, for the trusses that stand on them (GG 5b has the rest)
print('\nNORTH LEGS, centres')
NORTH={}
for bent,o,turn_,half,rows,(z0,z1) in ((1,(1150.55,0),0,7.6,(14.35,7.05,-8.35),(26,57)),(2,(1219.1,0),0,7.65,(14.35,7.05,-8.35),(25,58)),(3,(1284.65,11.3),13,7.7,(11.4,4.1,-11.4),(28,60))):
  c,k=np.cos(np.radians(turn_)),np.sin(np.radians(turn_)); du,dv=N['u']-o[0],N['v']-o[1]; x,y=du*c+dv*k,dv*c-du*k
  for row,tag in zip(rows,('W','M','E')):
    for sx in (-1,1):
      m=(abs(x-sx*half)<.6)&(abs(y-row)<.75)&(N['z']>z0)&(N['z']<z1)
      if m.sum()<12: continue
      # across, the outer face is one sharp line
      out=1 if tag!='E' else -1; X=np.percentile(x[m]*sx,97)-POST/2; Y=sum(faces(y[m]*out,share=.2))/2-POST/2+.05; q=(o[0]+sx*X*c-out*Y*k,o[1]+sx*X*k+out*Y*c); NORTH[bent,tag,sx]=q
      print(f'  bent {bent} {tag}{"S" if sx<0 else "N"}: ({two(q)}), {m.sum()} points; on the line u {on("north",q):.2f} offset {off("north",q):.2f}')
  mid=[(abs(x)<.6)&(abs(y-row)<.6)&(N['z']>z0)&(N['z']<z1) for row in rows]; print(f'  bent {bent}, a post midway between south and north legs, points: '+', '.join(f'{t} {m.sum()}' for t,m in zip('WME',mid)))
  m=(abs(abs(x)-half)<.6)&(abs(y-(rows[1]+rows[2])/2)<.5)&(N['z']>z0)&(N['z']<z1); print(f'  bent {bent}, a post midway between middle and east legs: {m.sum()} points')

# --- the north truss
print('\nNORTH TRUSS')
LEGS_EAST=lambda u:np.interp(u,[1142.93,1226.79,NORTH[3,'E',-1][0],NORTH[3,'E',1][0]],[-8.3,-8.3,NORTH[3,'E',-1][1],NORTH[3,'E',1][1]])
for a in (('west bottom chord, bent 1 to 2',1144,1211,14.4,-9.3,-8.4),('west bottom chord, over bent 2',1213,1226,14.2,-9.3,-8.4),('west bottom chord, bent 2 to 3',1228,1274,14,-9.3,-8.4),('west bottom chord, over bent 3',1276,1288.5,13.6,-9.3,-8.4),('west bottom chord, past bent 3',1291,1309,13.8,-9.35,-8.5),):
  ends=show_chord('north',*a); outer_face(N,'  its outer face, heights',ends,chord(N,*a[1:])[1],-9.8,-8.3)
  if a[1]<1250: outer_face(N,'  the top chord over it, outer face, heights',ends,chord(N,*a[1:])[1],-2.2,-.6,.2)
def west_of(u): return np.where(u<1227,14.35,np.where(u<1274.6,14.35+(u-1226.8)*np.tan(np.radians(7.35)),np.where(u<1289.6,20.5+(u-1274.6)*np.tan(np.radians(13)),24.0+(u-1289.6)*np.tan(np.radians(18.7)))))
near=abs(N['v']-west_of(N['u']))<.55
for a,b in ((1144,1200),(1200,1226),(1228,1250),(1250,1274),(1291,1309)):
  m=near&(N['u']>a)&(N['u']<b); layer(N,m,-9.8,-8.3,f'west bottom chord, top, u {a} to {b}');
  if a<1250: layer(N,m,-2.2,-.6,f'west top chord, top, u {a} to {b}')
  if a<1200: layer(N,m,-2.2,-.6,'west top chord, all of its side',.03)
m=(N['u']>1212)&(N['u']<1240)&(abs(N['v']-LEGS_EAST(N['u'])+.1)<.3); layer(N,m,-9.8,-8.4,'east bottom chord, top')
# the net's beams lie outside the east chord at its height, evenly spread; the chord's face is the step in the count
for a,b in ((1212,1226),(1226,1240),(1240,1262)):
  y=LEGS_EAST(N['u'])-N['v']; m=(N['u']>a)&(N['u']<b)&(N['h']>-9.5)&(N['h']<-8.45); inner=m&(y>-.2)&(y<.7); h,e=np.histogram(y[m],np.arange(-.2,2,.1)); h=np.convolve(h,np.ones(2),'valid'); step=e[1:-2][np.argmax(h[:-2]-h[2:])]+.1; print(f'  east bottom chord, u {a} to {b}: its outer face {step:.2f} outside the line between the legs\' centres, {inner.sum()} points within 0.7 of that line, {int((m&(y>.8)&(y<2)).sum())} of the net from 0.8 to 2.0')
RUNS=(('bent 1 to 2',(1143,14.35),(1212,14.35)),('over bent 2',(1211,14.35),(1227.3,14.35)),('bent 2 to 3',(1226.8,14.35),(1275,20.55)),('over bent 3',(1274,20.35),(1290.2,24.1)),('past bent 3',(1289,23.8),(1309.5,30.7)))
JOINTS=[]
for label,a,b in RUNS:
  t,y,L=frame(N,a,b); m=(abs(y)<.6)&(t>-1.2)&(t<L+1.2)&(N['h']<-2.2)&(N['h']>-8); e=np.arange(-1.2,L+1.25,.05); bands=[]
  for low_,high_ in ((-7.6,-6.9),(-6.4,-5.4),(-5.4,-4.4),(-4.4,-3.4),(-3.4,-2.4)): h,_=np.histogram(t[m&(N['h']>low_)&(N['h']<high_)],e); bands.append(np.convolve(h,np.ones(15),'same'))
  s=np.sort(np.array(bands),0)[1]+.01*np.sum(bands,0); got=[]
  while s.max()>3.2:  # a post is dense at every height, a diagonal at one
    i=int(np.argmax(s)); k=m&(abs(t-e[i])<.6); f=np.percentile(t[k],[8,92]); got.append((f.mean(),np.ptp(f),int(k.sum()))); s[max(0,i-40):i+40]=0
  got=sorted(g for g in got if g[1]<.9); c=(np.array(b)-a)/L; print(f'  west posts, {label}: '+' '.join(f'({a[0]+g[0]*c[0]:.2f} {a[1]+g[0]*c[1]:.2f} n{g[2]})' for g in got)); JOINTS+=[(a[0]+g[0]*c[0],a[1]+g[0]*c[1]) for g in got]
JOINTS=np.array(JOINTS); JOINTS=JOINTS[np.argsort(JOINTS[:,0])]; keep=[0]
for i in range(1,len(JOINTS)):
  if JOINTS[i,0]-JOINTS[keep[-1],0]>1: keep.append(i)
JOINTS=JOINTS[keep]
if not (abs(JOINTS[:,0]-1289.6)<1).any(): JOINTS=np.insert(JOINTS,np.searchsorted(JOINTS[:,0],1289.6),(1289.6,23.96),0)
print('  panels: joint to joint, points on the bar that rises to the north and on the one that falls')
for a,b in zip(JOINTS[:-1],JOINTS[1:]):
  t,y,L=frame(N,a,b); m=(abs(y)<.6)&(t>.8)&(t<L-.8)&(N['h']>-7.6)&(N['h']<-2.6); g=[int((m&(abs(N['h']-(h0+(h1-h0)*t/L))<.4)).sum()) for h0,h1 in ((-8.8,-1.3),(-1.3,-8.8))]
  print(f'    {a[0]:.2f} {a[1]:.2f} | on the line u {on("north",a):.2f} offset {off("north",a):.2f} | {L:.2f} long, rises {g[0]}, falls {g[1]}')
a=JOINTS[-1]; print(f'    {a[0]:.2f} {a[1]:.2f} | on the line u {on("north",a):.2f} offset {off("north",a):.2f}')
bars,posts=[],[]
for a,b in zip(JOINTS[:-1],JOINTS[1:]):
  t,y,L=frame(N,a,b); posts.append(t[(abs(y)<.6)&(abs(t)<.8)&(N['h']>-5.4)&(N['h']<-4.4)])
  for h0,h1 in ((-8.7,-1.1),(-1.1,-8.7)):
    d=(N['h']-h0-(h1-h0)*t/L)*L/np.hypot(L,7.6); m=(abs(y)<.6)&(t>1.2)&(t<L-1.2)&(N['h']>-7.4)&(N['h']<-2.6)&(abs(d)<.8)
    if (m&(abs(d)<.3)).sum()>150: bars.append(d[m])
width(np.concatenate(bars),'west diagonals, how wide from the side'); width(np.concatenate(posts),'west posts, how wide from the side')
m=(N['u']>1160)&(N['u']<1210)&(N['a']>9.5)&(N['a']<13.4)&(N['h']>-9.4)&(N['h']<-8.3); u=(N['u'][m]-1158.12)%7.62; k=abs(u-3.81)<.45; print(f'  flat bars from the west chord cross at v {np.median(N["v"][m][k]):.2f} ({k.sum()} points), so they run on to v {2*np.median(N["v"][m][k])-14.35:.2f}')
def between(a,b,parts): a,b=np.array(a),np.array(b); return f'{np.hypot(*(b-a)):.2f} long, {parts} panels of {np.hypot(*(b-a))/parts:.2f}: '+' '.join(f'({j[0]:.2f} {j[1]:.2f} | {on("north",j):.2f} {off("north",j):.2f})' for j in (a+(b-a)*np.arange(parts+1)[:,None]/parts))
print('  even joints of the two trusses that hardly show, N2 to bent 1, bent 1, 1 to 2, bent 2, 2 to 3, bent 3):')
for tag,v in (('E',-8.3),('M',6.95)):
  ends=[(1142.93-53.34,v),(1142.93,v),(1158.12,v),(1211.44,v),(1226.79,v)]+[NORTH[3,tag,-1],NORTH[3,tag,1]]
  for a,b,parts in zip(ends[:-1],ends[1:],(7,2,7,2,7,2)): print(f'    {tag} '+between(a,b,parts))
m=(N['u']>1093)&(N['u']<1140)&(N['a']>4)&(N['a']<12.9)&(N['h']>-9.6)&(N['h']<-8.4); t=N['a'][m]; print(f'  N2 to bent 1, west, at the bottom chord\'s height: {m.sum()} points, all of the net\'s beams, at offsets from {t.min():.2f}; none in between')
m=(N['u']>1089.8)&(N['u']<1092.2)&(N['v']>6)&(N['v']<9.2)&(N['z']>55.8)&(N['z']<57); print(f'  N2\'s ledge: top {np.median(N["z"][m]):.2f}, v {two(np.percentile(N["v"][m],[2,98]))}, u to {np.percentile(N["u"][m],98):.2f}, {m.sum()} points')

# --- pictures
import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
def dots(ax,x,y,xr,yr,title,size=1.5): ax.plot(x,y,'k.',ms=size,alpha=.7); ax.set_xlim(*xr); ax.set_ylim(*yr); ax.set_aspect('equal'); ax.grid(alpha=.35); ax.set_title(title,fontsize=9)
def save(name): plt.tight_layout(); plt.savefig(os.path.join(OUT,name+'.png'),dpi=62); plt.close()
BENTS=dict(south=(-1138.5,-1142.8,-1147,-1184,-1188.5,-1193,-1241,-1244.6,-1248.4),north=(1143,1150.6,1158.1,1211.5,1219.1,1226.8,1277,1285,1293)); MIDWAY=dict(south=(-1104,-1120,-1130,-1155,-1165,-1175,-1205,-1217,-1229),north=(1095,1116,1135,1170,1185,1200,1240,1252,1265))
for end,p in P.items():
  f,ax=plt.subplots(4,1,figsize=(30,17)); mid=sum(ENDS[end])/2
  for i,(side,a,b) in enumerate(((1,ENDS[end][0],mid),(1,mid,ENDS[end][1]),(-1,ENDS[end][0],mid),(-1,mid,ENDS[end][1]))):
    m=(p['a']*side>8)&(p['a']*side<18)&(p['q']>a)&(p['q']<b)&(abs(p['h']+6)<9); dots(ax[i],p['q'][m],p['h'][m],(a,b),(-14,3),f"{end}, {'west' if side>0 else 'east'} edge, offset 8 to 18, z less road",1)
  save(f'{end}-edges')
  for what,us in (('bents',BENTS[end]),('midway',MIDWAY[end])):
    f,ax=plt.subplots(3,3,figsize=(30,17 if what=='midway' else 30))
    for x,u in zip(ax.flat,us): m=(abs(p['q']-u)<2)&(abs(p['a'])<26)&(p['h']>(-16 if what=='midway' else -36)); dots(x,p['a'][m],p['h'][m],(26,-26),(-16 if what=='midway' else -36,4),f'{end} u {u}, 4 m thick, west left')
    save(f'{end}-sections-{what}')
  f,ax=plt.subplots(2,1,figsize=(30,22)); u=np.arange(*ENDS[end])
  for x,(a,b) in zip(ax,((-9.5,-8.4),(-5,-1))): m=(p['h']>a)&(p['h']<b)&(abs(p['a'])<26); dots(x,p['u'][m],p['v'][m],ENDS[end],(p['v'][m].min(),p['v'][m].max()),f'{end}, plan, z less road {a} to {b}'); x.plot(u,LINES[end].at(u)[1],'r-',lw=.6)
  save(f'{end}-plan')
for name,(a,b,c,d) in dict(A=(-1155,-1130,-20,20),B=(-1202,-1175,-25,12),C=(-1262,-1232,-45,-5)).items():
  zs=range(28,63,3) if name!='C' else range(40,60,2); f,ax=plt.subplots(2,(len(zs)+1)//2,figsize=(32,17))
  for x,z in zip(ax.flat,zs): m=(S['u']>a)&(S['u']<b)&(S['v']>c)&(S['v']<d)&(abs(S['z']-z)<.5); dots(x,S['u'][m],S['v'][m],(a,b),(c,d),f'{name}, z {z-.5} to {z+.5}, {m.sum()}',2); [x.plot(*p,'r+',ms=9) for p in CENTRES[name].values()]
  save(f'south-leg-{name}-slices')

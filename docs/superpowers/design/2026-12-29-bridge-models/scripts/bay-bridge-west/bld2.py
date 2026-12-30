import duckdb,glob,os,json,sys,numpy as np
D=os.path.dirname(os.path.abspath(__file__)); R=os.path.expanduser('~/.cache/sfhousing/raw/'); g=lambda p:glob.glob(R+p+'*')[0]
fr=json.load(open(D+'/frame.json')); c=duckdb.connect(); c.execute('LOAD spatial')
from pyproj import Transformer
decks=json.load(open(g('f2bb69855ebf')))
def run(name,lon,lat,line,near,edge):
  AE=f'+proj=aeqd +lat_0={lat} +lon_0={lon} +ellps=WGS84 +type=crs'
  w=f"LINESTRING({','.join(f'{a} {b}' for a,b in line)})"
  q=f"""WITH l AS (SELECT ST_Transform(ST_GeomFromText('{w}'),'EPSG:4326','{AE}',always_xy:=true) L),
  b AS (SELECT id,height,num_floors,min_height,datasets,ST_Transform(ST_SetCRS(geom,'EPSG:4326'),'EPSG:4326','{AE}',always_xy:=true) g FROM read_parquet('{g('0a8bca61efe4')}') WHERE ST_XMin(geom) BETWEEN {min(a for a,_ in line)-.004} AND {max(a for a,_ in line)+.004} AND ST_YMin(geom) BETWEEN {min(b for _,b in line)-.004} AND {max(b for _,b in line)+.004})
  SELECT b.id,ST_Distance(b.g,l.L) d,ST_Area(b.g) a,ST_Area(ST_Intersection(b.g,ST_Buffer(l.L,{edge}))) ov,b.height,b.num_floors,b.min_height,b.datasets,ST_AsText(b.g) t FROM b,l WHERE ST_Distance(b.g,l.L)<{near} ORDER BY 1"""
  rows=c.execute(q).fetchall(); print('=====',name,len(rows))
  T=Transformer.from_crs(AE,'EPSG:4326',always_xy=True)
  L=np.array(Transformer.from_crs('EPSG:4326',AE,always_xy=True).transform(*np.array(line).T)).T
  u=(L[-1]-L[0])/np.hypot(*(L[-1]-L[0])); 
  if name=='bay': b=np.radians(fr['bearing']); u=np.array([np.sin(b),np.cos(b)])
  out=[]
  for r in rows:
    import re
    p=np.array([[float(v) for v in s.split()] for s in re.findall(r'-?[\d.]+(?:e-?\d+)? -?[\d.]+(?:e-?\d+)?',r[8])]); X=p@u; Y=p@np.array([-u[1],u[0]])
    m=c.execute(f"select method,model_reason,triangles from read_parquet('{g('7fd5e4b9128d')}') where bid=?",[r[0]]).fetchall()
    pc=c.execute(f"select parcel_id,method,fallback,hs,ground_m,ground_min_m,list_transform(boxes,lambda x:[round(x.base_m,1),round(x.height_m,1)]) from read_parquet('{g('f3ed8c6b98b0')}') where bid=?",[r[0]]).fetchall()
    rf=c.execute(f"select roof,fallback,ground_m,round(lng,6),round(lat,6),eave_m,ridge_m from read_parquet('{g('7ec0410b2205')}') where bid=?",[r[0]]).fetchall()
    out.append((X.min(),r,X,Y,m,pc,rf,p))
  for _,r,X,Y,m,pc,rf,p in sorted(out,key=lambda q:q[0]):
    print(f"{r[0]} d={r[1]:.1f} area={r[2]:.0f} underdeck={r[3]:.0f} X[{X.min():.1f},{X.max():.1f}] Y[{Y.min():.1f},{Y.max():.1f}] ovh={r[4]} fl={r[5]} minh={r[6]} {r[7]}")
    print('    solid',m,'pieces',[(q[0],q[1],q[2],q[3],q[4] and round(q[4],1),q[5] and round(q[5],1),q[6][:6]) for q in pc][:4],'roofs',rf)
def LL(x,y):
  b=np.radians(fr['bearing']); T=Transformer.from_crs(f"+proj=aeqd +lat_0={fr['lat']} +lon_0={fr['lon']} +ellps=WGS84",'EPSG:4326',always_xy=True); return T.transform(x*np.sin(b)-y*np.cos(b),x*np.cos(b)+y*np.sin(b))
run('bay',fr['lon'],fr['lat'],[LL(-1760,0),LL(1580,0)],25,13)
gg=[q for q in decks if q.get('structure')=='golden-gate-bridge' and q['paint']=='highway']; 
s=np.array(gg[0]['stations'])[:,:2]; s2=np.array(gg[1]['stations'])[:,:2]
o=[(float(a),float(np.interp(a,[0,1],[0,1]))) for a in []]
n=np.array([[np.interp(t,np.linspace(0,1,len(k)),k[:,i]) for i in(0,1)] for t in np.linspace(0,1,2) for k in [s]])
line=[tuple(p) for p in s]
line=[(-122.4751,37.8068)]+line if abs(s[0][1]-37.808)<.001 else line
run('ggb',-122.4785,37.8199,line,40,17)

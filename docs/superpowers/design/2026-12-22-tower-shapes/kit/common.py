import os,glob,sys,json,collections,numpy as np,shapely,pyarrow.parquet as pq,pyarrow.compute as pc,pyarrow as pa
H=os.path.dirname(os.path.abspath(__file__))
WT=os.environ['SFH_REPO']  # the repository's root
R=os.path.expanduser('~/.cache/sfhousing/raw/')
raw=lambda s: glob.glob(R+s+'*')[0]
SF='626a57f8'
sys.path.insert(0,WT+'/pipeline/lidar-raster'); sys.dont_write_bytecode=True
def load():
  r=pq.read_table(raw('0b5bc479')); r=r.filter(r['sliced']).to_pylist()
  bids=[x['bid'] for x in r]
  fp=pq.read_table(raw('0a8bca61'),columns=['id','geom'],filters=[('id','in',bids)]).to_pylist()
  from pyproj import Transformer
  T=Transformer.from_crs('EPSG:4326','EPSG:7131',always_xy=True)
  fps={x['id']:shapely.make_valid(shapely.transform(shapely.from_wkb(x['geom']),lambda a:np.column_stack(T.transform(a[:,0],a[:,1])))) for x in fp}
  b=pq.read_table(raw('cb71e7a3'),filters=[('bid','in',bids)]).to_pylist()
  boxes=collections.defaultdict(list)
  for x in b:
    g=shapely.from_wkb(x['geom']) if x['geom'] else fps[x['bid']]
    boxes[x['bid']].append((x['src'],x['base_m'],x['height_m'],g))
  t=pq.read_table(raw('5a161915'),columns=['bid','parcel_id','triangles','boxes'],filters=[('bid','in',bids)]).to_pylist()
  tri=collections.Counter(); lots=collections.defaultdict(list)
  for x in t:
    tri[x['bid']]+=x['triangles']; lots[x['bid']].append((x['triangles'],x['parcel_id']))
  for x in r:
    x['fp']=fps[x['bid']]; x['boxes']=boxes[x['bid']]; x['tri']=tri[x['bid']]
    x['lots']=[p for _,p in sorted(lots[x['bid']],key=lambda q:-q[0])]
    x['parts']=any(q[0]=='part' for q in x['boxes'])
  return sorted(r,key=lambda x:x['bid'])

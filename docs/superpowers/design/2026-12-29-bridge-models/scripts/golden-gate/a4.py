"""Final frame: origin moved 7.26 m north to the midpoint of the tower shafts. Writes frame.json, f.npz, deck.json."""
import sys; sys.path.insert(0,'/private/tmp/claude-501/s/805967594008/scratchpad/ggb')
from lib import *; import json,os
from pyproj import Transformer
P0='+proj=aeqd +lat_0=37.8197 +lon_0=-122.47845 +ellps=WGS84'
P1='+proj=aeqd +lat_0=37.819689 +lon_0=-122.478541 +ellps=WGS84'
th=np.radians(95.2947)
lon,lat=Transformer.from_crs(P1,'EPSG:4326',always_xy=True).transform(7.26*np.cos(th),7.26*np.sin(th)); lon,lat=round(lon,7),round(lat,7)
P=f'+proj=aeqd +lat_0={lat} +lon_0={lon} +ellps=WGS84'; print(lon,lat)
def fr(X,Y): return X*np.cos(th)+Y*np.sin(th), -X*np.sin(th)+Y*np.cos(th)
d=np.load(D+'pts.npz'); u,v=fr(*Transformer.from_crs(P0,P,always_xy=True).transform(d['x'],d['y']))
np.savez(D+'f.npz',u=u,v=v,z=d['z'],c=d['cls'],ret=d['ret'],nret=d['nret'],src=d['src'],inten=d['inten'])
json.dump(dict(proj=P,lon0=lon,lat0=lat,bearing=354.7053),open(D+'frame.json','w'))
p=os.path.expanduser('~/.cache/sfhousing/raw/f2bb69855ebf799b27dc5cc92dcb56a87ecf0b385642d5104d610e2414297d9d'); p=p+'/decks.json' if os.path.isdir(p) else p
t=Transformer.from_crs('EPSG:4326',P,always_xy=True); out=[]
for x in json.load(open(p)):
  if x.get('structure')=='golden-gate-bridge':
    s=np.array(x['stations'],float); a,b=fr(*t.transform(s[:,0],s[:,1])); out.append(dict(id=str(x['id']),paint=x['paint'],slab=x['slab'],st=np.c_[a,b,s[:,2:]].round(2).tolist()))
    if x['paint']=='highway': print(x['id'][:30]); print('\n'.join(' '.join(f'{q:8.2f}' for q in r) for r in out[-1]['st'][::3]))
    else: print(x['paint'],x['slab'],'v',b.min().round(1),b.max().round(1),'u',a.min().round(),a.max().round())
json.dump(out,open(D+'deck.json','w'))

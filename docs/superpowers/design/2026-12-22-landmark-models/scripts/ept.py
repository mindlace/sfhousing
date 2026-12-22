import json,sys,io,urllib.request,concurrent.futures as cf,numpy as np,laspy
from math import *
B='https://s3-us-west-2.amazonaws.com/usgs-lidar-public/CA_SanFrancisco_1_B23/'
def get(u):
    for i in range(4):
        try: return urllib.request.urlopen(B+u,timeout=60).read()
        except Exception as e: err=e
    raise err
ept=json.loads(get('ept.json')); b=ept['bounds']; size=b[3]-b[0]
R=6378137
def merc(lng,lat): return R*radians(lng), R*log(tan(pi/4+radians(lat)/2))
def fetch(name,lng,lat,half_m,maxd):
    cx,cy=merc(lng,lat); k=1/cos(radians(lat)); h=half_m*k
    box=(cx-h,cy-h,cx+h,cy+h)
    keys=[];todo=['0-0-0-0'];H={}
    def hit(key):
        d,x,y,z=map(int,key.split('-')); s=size/2**d
        x0=b[0]+x*s;y0=b[1]+y*s
        return x0<box[2] and x0+s>box[0] and y0<box[3] and y0+s>box[1]
    def load(k): H.update(json.loads(get(f'ept-hierarchy/{k}.json')))
    load('0-0-0-0'); st=['0-0-0-0']
    while st:
        k0=st.pop()
        if k0 not in H or not hit(k0): continue
        if H[k0]==-1: load(k0)
        if H[k0]>0: keys.append(k0)
        d,x,y,z=map(int,k0.split('-'))
        if d<maxd:
            for i in range(8): st.append(f'{d+1}-{2*x+(i&1)}-{2*y+(i>>1&1)}-{2*z+(i>>2)}')
    print(name,'nodes',len(keys),'pts',sum(H[k] for k in keys),flush=True)
    def one(k):
        l=laspy.read(io.BytesIO(get(f'ept-data/{k}.laz')))
        X=np.asarray(l.x);Y=np.asarray(l.y); m=(X>box[0])&(X<box[2])&(Y>box[1])&(Y<box[3])
        return np.c_[(X[m]-cx)/k_,(Y[m]-cy)/k_,np.asarray(l.z)[m],np.asarray(l.classification)[m]]
    k_=k
    with cf.ThreadPoolExecutor(12) as ex: P=np.concatenate(list(ex.map(one,keys)))
    np.save(f'/tmp/w/{name}.npy',P.astype('f4')); print(name,P.shape,P[:,2].min(),P[:,2].max(),flush=True)
for a in [('sutro',-122.4528,37.7552,75),('salesforce',-122.3969,37.7898,75),('transamerica',-122.4028,37.7952,75)]:
    fetch(*a,12)

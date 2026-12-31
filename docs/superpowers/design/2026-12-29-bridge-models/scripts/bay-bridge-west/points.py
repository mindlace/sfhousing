"""bbw.npz (frame1.py) -> the fit's file: float32 (X, Y, z) triples, every class, as
scripts/bridge-fit/points.py writes the Golden Gate's. `points.py <bbw.npz> <out.f32>`"""
import sys,os,numpy as np
d=np.load(sys.argv[1]); n=len(d['X']); part=sys.argv[2]+'.part'
a=np.c_[d['X'],d['Y'],d['Z']].astype('<f4'); k=(a[:,0]>-1800)&(a[:,0]<1620); a=a[k]
a.tofile(part); os.replace(part,sys.argv[2]); print(n,len(a),a.min(0),a.max(0),dict(zip(*[v.tolist() for v in np.unique(d['c'][k],return_counts=True)])))

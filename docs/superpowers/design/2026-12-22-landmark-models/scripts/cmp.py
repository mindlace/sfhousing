import numpy as np,json,matplotlib;matplotlib.use('Agg');import matplotlib.pyplot as plt
from matplotlib.collections import PolyCollection
from scipy.spatial import cKDTree
C={'sutro':(-2.5,3.95,0,254.2,32),'salesforce':(-1.25,-2.95,0,4.3,34),'transamerica':(2.1,-4,9.1,4.65,30)}
rng=np.random.default_rng(1)
fig,ax=plt.subplots(1,6,figsize=(30,17))
for k,(n,(cx,cy,a,g,R)) in enumerate(C.items()):
    P=np.load(f'/tmp/w/{n}.npy').astype(float);a=np.radians(a);x=P[:,0]-cx;y=P[:,1]-cy
    P=np.c_[x*np.cos(a)+y*np.sin(a),-x*np.sin(a)+y*np.cos(a),P[:,2]-g]
    lo={'sutro':36,'salesforce':45,'transamerica':22}[n];hi={'sutro':234,'salesforce':326,'transamerica':260}[n]
    P=P[np.hypot(P[:,0],P[:,1])<R]
    d=json.load(open(f'/tmp/w/{n}.json'));V=np.array(d['p']).reshape(-1,3);T=V[np.array(d['i']).reshape(-1,3)]
    for j,(h) in enumerate((0,1)):
        A=ax[2*k+j];A.add_collection(PolyCollection(T[:,:,[h,2]],facecolor='#9db7d5',edgecolor='#33557a',lw=.3))
        q=P[P[:,2]>3][::3];A.plot(q[:,h],q[:,2],'r,',alpha=.35);A.set_xlim(-38,38);A.set_ylim(-3,340);A.set_aspect('equal');A.set_title(n+' '+'xy'[h])
    ar=np.linalg.norm(np.cross(T[:,1]-T[:,0],T[:,2]-T[:,0]),axis=1);t=rng.choice(len(T),1500000,p=ar/ar.sum());u=rng.random((len(t),2));u=np.where(u.sum(1,keepdims=True)>1,1-u,u)
    S=T[t,0]+u[:,:1]*(T[t,1]-T[t,0])+u[:,1:]*(T[t,2]-T[t,0])
    m=(P[:,2]>lo)&(P[:,2]<hi);q=P[m];q=q[rng.choice(len(q),min(len(q),60000),replace=False)]
    D=cKDTree(S).query(q)[0]
    print(n,'LiDAR->model m: median %.2f p75 %.2f p90 %.2f; within 1 m %.0f%%'%(*np.percentile(D,[50,75,90]),100*(D<1).mean()))
plt.tight_layout();plt.savefig('/tmp/w/cmp.png',dpi=48)

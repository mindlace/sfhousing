import numpy as np, matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
def secs(n,g,zs,h,ext,cx=0,cy=0):
    P=np.load(f'/tmp/w/{n}.npy'); P[:,2]-=g
    c=6;r=(len(zs)+c-1)//c
    fig,ax=plt.subplots(r,c,figsize=(4*c,4*r)); ax=ax.ravel()
    for a,z in zip(ax,zs):
        m=(P[:,2]>=z)&(P[:,2]<z+h); a.plot(P[m,0],P[m,1],'k,',alpha=.6); a.set_title(f'{z}-{z+h} n={m.sum()}'); a.set_xlim(cx-ext,cx+ext);a.set_ylim(cy-ext,cy+ext);a.set_aspect('equal');a.grid(alpha=.3)
    plt.tight_layout();plt.savefig(f'/tmp/w/{n}_sec.png',dpi=50);plt.close()
secs('sutro',254.2,[36,45,54,57,66,85,100,113,116,130,150,167,170,185,197,200,215,228,231,234,245,260,280,300],3,40,-8,4)
secs('salesforce',4.3,[2,10,20,40,80,120,140,160,180,200,220,240,255,270,280,290,300,310,316,320,324,326,328,331],2,40)
secs('transamerica',4.65,[2,8,14,20,30,45,60,80,100,110,120,130,140,150,160,175,190,200,204,206,215,230,245,256],2,35)

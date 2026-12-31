import sys; sys.path.insert(0,'/private/tmp/claude-501/s/805967594008/scratchpad/ggb')
from lib import *
u,v,z,c,*_=load(); T=640.21
rd=np.load(D+'road.npz'); R=np.interp(u,rd['u'],rd['z'])
print('ARCH nodes')
n0=-1090.05;dn=(1090.05-992.55)/13
w=(abs(v)>15)&(abs(v)<16.3)
k=np.array([n0+i*dn for i in range(14)])
# verticals: real positions
hh=w&(u>-1093)&(u<-990)&(z>50)&(z<54); pk=peaks(u[hh],.1,.25,-1093,-990,.5); print('spandrel verticals',[(round((a+b)/2,2),n) for a,b,n in pk])
for i,q in enumerate(k):
  r=[]
  for lo_,nm in ((0,'low'),(1,'up')):
    # approx heights
    s=[]
    for d in(-1.0,-.8,.8,1.0):
      m=w&(abs(u-q-d)<.12)&(z>9)&(z<50.2)
      if m.sum()<4: continue
      p=[a for a in peaks(z[m],.15,.25,9,51,.3) if a[2]>2]
      s.append((d,[(a,b) for a,b,_ in p]))
    if nm=='low': print(i,round(q,2),s)

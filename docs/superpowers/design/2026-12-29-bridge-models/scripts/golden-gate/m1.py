import sys; sys.path.insert(0,'/private/tmp/claude-501/s/805967594008/scratchpad/ggb')
from lib import *
u,v,z,*_=load(); T=640.21
def pk(a,res=.05,thr=.12):
  h,e=np.histogram(a,np.arange(0,26,res)); s=np.convolve(h,np.ones(3),'same'); t=thr*np.sort(s)[-5:].mean(); r=[]
  for i in range(2,len(s)-2):
    if s[i]>=t and s[i]==s[i-2:i+3].max() and s[i]>1.8*np.median(s[max(0,i-12):i+13]) and (not r or e[i]-r[-1][0]>.2):
      w=abs(a-e[i]-res/2)<.2; r.append((round(float(np.median(a[w])),2),int(s[i])))
  return r
for s in(-T,T):
  print('\nTOWER',s)
  for lo,hi in((1,3.5),(5,12),(15,20.2),(23,55),(80,118),(130,158),(170,190),(198,213),(214.8,222)):
    m=(abs(u-s)<14)&(abs(v)<24)&(z>lo)&(z<hi); 
    leg=m&(abs(v)>9.5)
    print(f'z {lo}-{hi} n={leg.sum()}  |du| faces',pk(abs(u[leg]-s)),'\n      |v| faces',pk(abs(v[leg])))
    q=m&(abs(v)<10)
    if q.sum()>50: print('      between legs n',q.sum(),'|du|',pk(abs(u[q]-s)))

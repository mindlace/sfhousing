import sys; sys.path.insert(0,'/private/tmp/claude-501/s/805967594008/scratchpad/ggb')
from lib import *
u,v,z,c,*_=load(); T=640.21; h=np.load(D+'h.npy'); av=abs(v)
print('truss outer faces: h histogram, main span, clean pieces')
w=(abs(u)<600)&(abs(u)>40)
m=w&(av>14.05)&(av<14.4)&(h>-10)&(h<.2); H,e=np.histogram(h[m],np.arange(-10,.25,.1)); print(' '.join(f'{a:.1f}:{b}' for a,b in zip(e,H)))
m=w&(h>-6)&(h<-2.2)&(av<16)&(av>11); print('web members |v|',peaks(av[m],.05,.15,11,16,.1))
m=w&(h>-9.3)&(h<-8.35)&(av<16)&(av>11); print('bottom chord |v|',peaks(av[m],.05,.15,11,16,.1))
m=w&(av<11)&(h<-1)&(h>-12); print('between trusses, under the road: n',m.sum(),'per m',round(m.sum()/1120,2),peaks(h[m],.2,.3,-12,-1,.2))
# diagonals: angle and width, folded
per=15.2172; f=((u+.1018)%per); m=w&(av>13)&(av<14.5)&(h>-8)&(h<-1.7); 
H,_,_=np.histogram2d(h[m],f[m],[np.arange(-8,-1.6,.6),np.arange(0,per+.4,.4)]); print('folded on the hanger spacing (rows h, cols u):'); 
for r,a in zip(H,np.arange(-8,-1.6,.6)): print(f'{a:5.1f}',' '.join(f'{int(x):4d}' for x in r))
print('\nTRAVELLERS: things under the truss')
m=(h<-9.7)&(h>-15)&(av<26)&(z>20)&(u>-975)&(u<700); g=np.floor(u[m]/2).astype(int); n=np.bincount(g+600); on=[i for i in range(len(n)) if n[i]>25]; r=[]
for i in on:
  a=(i-600)*2
  if r and a-r[-1][1]<=4: r[-1][1]=a+2;r[-1][2]+=int(n[i])
  else: r.append([a,a+2,int(n[i])])
for a,b,k in r:
  t=m&(u>=a)&(u<b); print((a,b),k,'|v|',np.percentile(av[t],[2,98]).round(1),'h',np.percentile(h[t],[2,98]).round(1),'sides',int((v[t]>0).sum()),int((v[t]<0).sum()))
print('\nLAMPS'); m=(av>10)&(av<13.2)&(h>7)&(h<8.6)&(abs(u)<1300); 
for s in(1,-1):
  k=peaks(u[m&(v*s>0)],.5,.15,-1300,1300,1.0); print(s,[round((a+b)/2,1) for a,b,n in k if n>15])
print('lamp top h',peaks(h[m],.1,.3,7,8.6,.2),'v',np.percentile(av[m],[5,50,95]).round(1))
print('\nNET'); m=(h>-7.2)&(h<-5.9)&(av>15.2)&(av<22); H=np.histogram(u[m&(v>0)],np.arange(-1000,1001,10))[0]; H2=np.histogram(u[m&(v<0)],np.arange(-1000,1001,10))[0]
for nm,X in(('W',H),('E',H2)):
  r=[]
  for i,x in enumerate(X):
    a=-1000+10*i
    if x>200:
      if r and r[-1][1]==a: r[-1][1]=a+10
      else: r.append([a,a+10])
  print(nm,r)
m=(z>5)&(h>9)&(abs(abs(v)-13.7)>3)&(abs(u)<970)&(abs(abs(u)-T)>12); print('stray points high in the air',m.sum())
print('\nFENDER by v'); du=u+T
for q in(0,10,20,25,30,35,40,43):
  t=(z>4.25)&(z<4.6)&(abs(av-q)<.6)&(abs(du)<30)&~((av<22)&(abs(du)<12)); a=abs(du[t]); print(q,np.percentile(a,[3,97]).round(1),int(t.sum()),end=' | ')
t=(z>4.25)&(z<4.6)&(abs(du)<.8)&(av>22); print('at du 0 |v|',np.percentile(av[t],[3,97]).round(1))
t=(abs(v)<3)&(du<0)&(du>-26)&(du<-17); print('fender profile',[(zz,peaks(-du[t&(abs(z-zz)<.3)],.1,.4,17,26,.4)) for zz in(.5,1.5,3)])

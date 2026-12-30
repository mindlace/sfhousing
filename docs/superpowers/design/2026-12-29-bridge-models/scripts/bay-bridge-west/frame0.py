import numpy as np,os
D=os.path.dirname(os.path.abspath(__file__)); d=np.load(D+'/pts.npz'); x,y,z,c=(d[k].astype(float) for k in 'xyzc')
b=np.radians(40.36712616488653); s=x*np.sin(b)+y*np.cos(b); t=-x*np.cos(b)+y*np.sin(b)
# cable points: far above deck between towers
q=(z>92)&(s>-1200)&(s<1450)&(z<165)&(abs(t+9)<20)&(c!=7)
tw=[-1003,-300,460,1163]
for w in tw: q&=abs(s-w)>15
S,TT,Z=s[q],t[q],z[q]
for side,rng in(('L',(-3,6)),('R',(-24,-15))):
  m=(TT>rng[0])&(TT<rng[1]); A=np.polyfit(S[m],TT[m],1)
  for _ in range(6):
    r=TT[m]-np.polyval(A,S[m]); 
    k=abs(r)<1; A=np.polyfit(S[m][k],TT[m][k],1)
  r=TT[m]-np.polyval(A,S[m]); print(side,m.sum(),A,np.degrees(np.arctan(A[0])),r[k].std())
  for lo in range(-1200,1450,100):
    u=(S[m]>lo)&(S[m]<lo+100)&k
    if u.sum()>200: print(lo,u.sum(),round(np.median(r[u]),2),end='; ')
  print()
for zl in((20,60),(10,20),(60,66)):
  q=(z>zl[0])&(z<zl[1])&(s>20)&(s<140)&(abs(t+9)<25)
  h,e=np.histogram(s[q],np.arange(20,140,1)); print(zl,[(int(a),int(n)) for a,n in zip(e,h) if n>50])

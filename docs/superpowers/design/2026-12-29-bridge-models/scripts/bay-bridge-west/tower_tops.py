"""What stands over the leg tops, and the piers: heights from the leg-top platform t."""
import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from sb import *
T={'W2':(-1083.7,136.8),'W3':(-379.4,150.4),'W5':(379.35,150.4),'W6':(1083.55,136.8)}
p=lambda v,*q:np.round(np.percentile(v,q),2).tolist() if len(v)>10 else None
for n,(c,t) in T.items():
  x,y,z=sl(c-14,c+14); dx=abs(x-c); a=abs(y); h=z-t; print(n)
  print('  levels over t: hood |y| 9.2-10.8',pk(h[(a>9.2)&(a<10.8)&(dx<1.3)],-1,9,.05,.04),'\n   |y| 11.3-11.9',pk(h[(a>11.3)&(a<11.95)&(dx<1.2)],-1,9,.05,.05),' |y| 8.2-8.7',pk(h[(a>8.2)&(a<8.75)&(dx<1.2)],-1,9,.05,.06),'\n   between, |y| 2-6',pk(h[(a>2)&(a<6)&(dx<1.2)],-4,9,.05,.03),'\n   middle |y|<.8',pk(h[(a<.8)&(dx<1.2)],-4,11,.05,.03))
  q=(h>6.35)&(h<6.65)&(a>8)&(a<12); print('  hood top |y|',p(a[q],2,98),'dx',p(dx[q],98)); q=(h>3)&(h<5.6)&(a>9)&(a<11); print('  hood body side faces dx',pk(dx[q],1,3.2,.05,.06,8)); q=(h>2)&(h<5)&(dx>1.5)&(dx<2.3); print('  hood body |y| faces',pk(a[q],8,12.4,.1,.06,8)); q=(h>1)&(h<5)&(dx<1.1)&(a>11.2); print('  outer face',pk(a[q],11,12.5,.05,.1,8))
  for l,hh,nm in ((4.2,4.7,'platform between'),(5.3,5.8,'upper rail'),(.6,1.4,'cap deck')): q=(h>l)&(h<hh)&(a<8)&(a>1.4); print('   ',nm,'dx',p(dx[q],50,97),'n',q.sum())
  q=(h>1.6)&(h<4.1)&(a<8.3)&(dx<1.6); print('  windows: |y| where points stand',[(round(float(e),1),int(k)) for e,k in zip(np.arange(0,8.3,.4),np.histogram(a[q],np.arange(0,8.4,.4))[0])])
  q=(h>-3.2)&(h<1)&(a<7.5)&(dx>.9)&(dx<1.7); print('  top strut faces dx',pk(dx[q],.9,1.7,.05,.1,8),'lowest z of its face',p(z[q&(abs(dx-1.33)<.12)],3))
  q=(a<1.6)&(h>7)&(h<10); print('  beacon: dx',p(dx[q&(h<7.7)],97),'|y|',p(a[q&(h<7.7)],97),'top',p(h[q],99.5))
print('PIERS')
for n,(c,t) in T.items():
  x,y,z=sl(c-40,c+40); dx=x-c; a=abs(y); print(n)
  for zz in (10.05,11.9): q=(abs(z-zz)<.12)&(abs(dx)<9)&(a<20.5); print('  top',zz,'dx',p(dx[q],1,99),'y',p(y[q],1,99),'|y| low',p(a[q],2))
  q=(z>10.4)&(z<11.7)&(abs(dx)<9)&(a<21); print('  outline z 10.4-11.7: end |y|',pk(a[q&(abs(dx)<3)],16,20.5,.1,.1),'side |dx|',pk(abs(dx[q&(a<15.5)&(a>9)]),6,8.6,.1,.1),'inner face |y|',pk(a[q&(abs(dx)<7)&(a<9.8)],5,9.8,.2,.1,8))
  for l,h in ((4.4,7.2),(7.7,9.8)):
    q=(z>l)&(z<h)&(abs(dx)<9)&(a<21); print('  outline',(l,h),'end |y|',pk(a[q&(abs(dx)<3)],16,20.5,.1,.1,8),'side near legs',pk(abs(dx[q&(a>10)&(a<15.5)]),5.5,8.8,.1,.1,8),'side middle',pk(abs(dx[q&(a<7)]),5,8.8,.1,.1,8))
  # chamfer: x where the end face stops, y where the side stops
  q=(z>7.7)&(z<11.8)&(abs(dx)<8.4)&(a>14); e=(a>np.median(a[q&(abs(dx)<2.5)])-.12); print('  end face to |dx|',p(abs(dx[q&e]),96),'side to |y|',p(a[q&(abs(dx)>7.35)],96))
  if n!='W2':
    for l,h in ((.6,5.5),):
      q=(z>l)&(z<h); print('  base wall: |dx| at |y|<16',pk(abs(dx[q&(a<16)]),12,19,.1,.08,8),'west/east',pk(-dx[q&(a<16)&(dx<0)],12,19,.1,.1,8),pk(dx[q&(a<16)&(dx>0)],12,19,.1,.1,8))
    q=(z>5.5)&(z<7.6); r=[]
    for yy in range(0,31,2): k=q&(abs(a-yy)<.5)&(abs(dx)<20); r.append((yy,p(dx[k],.5,99.5)))
    print('  base top outline: |y| -> dx',r,'tips y',p(y[q],.3,99.7)); 
    for d in (0,2,4,6,8,10,12,13,14,15): k=q&(abs(abs(dx)-d)<.3); print('    |dx|',d,'|y| reach',p(a[k],99),end=';')
    print(); q=(abs(dx)<2)&(a>18.8)&(a<29.5)&(z>5)&(z<8); print('  slope along y',[(yy,round(float(np.median(z[q&(abs(a-yy)<.4)])),2)) for yy in range(19,29)]); q=(a<16)&(a>8)&(z>5)&(z<8); print('  slope along x',[(d,round(float(np.median(z[q&(abs(abs(dx)-d)<.3)])),2)) for d in range(8,17) if (q&(abs(abs(dx)-d)<.3)).sum()>8])
  q=(abs(dx)<1.8)&(a<8)&(z>12.5)&(z<20); print('  strut over the pier: z',pk(z[q],12.5,20,.1,.03,6),'range by |y|<6',p(z[q&(a<6)],2,98),'dx faces',pk(abs(dx[q&(z<17)]),.2,2.4,.05,.1,8),'n',q.sum())

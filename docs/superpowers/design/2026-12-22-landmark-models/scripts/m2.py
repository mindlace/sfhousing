import numpy as np
from numpy import *
set_printoptions(precision=2,suppress=True,linewidth=170)
def edge(v,side,lo=0.05):   # position of the outermost dense line
    h,e=histogram(v,arange(-45,45,.2)); t=builtins.max(6,.25*h.max()); i=where(h>=t)[0]; 
    return e[i[0]]+.1 if side<0 else e[i[-1]]+.1
print('TRANSAMERICA'); P=load('transamerica.npy').astype(float);P[:,2]-=4.65
# angle: maximise peakiness on 60-62
def rot(P,a,c=(0,0)): 
    ca,sa=cos(a),sin(a); x=P[:,0]-c[0];y=P[:,1]-c[1]; return x*ca+y*sa,-x*sa+y*ca
m=(P[:,2]>40)&(P[:,2]<100)&(abs(P[:,0])<32)&(abs(P[:,1])<35)
import builtins
best=builtins.max(radians(arange(5,14,.1)),key=lambda a:sum((histogram(rot(P[(P[:,2]>60)&(P[:,2]<61)&m],a)[0],arange(-40,40,.1))[0]**2.)))
print('angle',degrees(best))
for z in [18,20,25,30,40,50,60,70,80,90,100,110,115,120,125,130,140,150,160,170,180,190,200,203,208,212,220,230,240,250,255,258]:
    q=P[(P[:,2]>=z)&(P[:,2]<z+1.5)&(hypot(P[:,0]-2,P[:,1]+4)<40-z*.1)]
    u,v=rot(q,best,(2,-4))
    # main shaft: v edges (N,S) use central u; u edges away from wings: |v|> 5
    c=abs(u)<builtins.max(2,(260-z)*.05); 
    k=abs(v)>5.5 if z<200 else ones(len(v),bool)
    w=abs(v)<4.5
    f=lambda a,s: edge(a,s) if len(a)>20 else nan
    print(z,'S %.1f N %.1f | W %.1f E %.1f | wing W %.1f E %.1f'%(f(v[c],-1),f(v[c],1),f(u[k],-1),f(u[k],1),f(u[w],-1),f(u[w],1)))
for z in [130,150,175,200,205]:
    q=P[(P[:,2]>=z)&(P[:,2]<z+1.5)]; u,v=rot(q,best,(2,-4)); e=(260-z)*.105
    for s,n in((-1,'W'),(1,'E')):
        k=(s*u>e+1.2)&(s*u<e+9)&(abs(v)<8); print(z,n,'wing v',percentile(v[k],[2,98]) if k.sum()>9 else None,'u',percentile(u[k],[2,98]) if k.sum()>9 else None)
print('SALESFORCE'); P=load('salesforce.npy').astype(float);P[:,2]-=4.3
for z in [6,10,20,40,60,80,100,120,140,160,180,190,200,210,220,230,240,250,260,270,280,290,300,305,310,315,320,323,326]:
    q=P[(P[:,2]>=z)&(P[:,2]<z+3)]; x,y=q[:,0]+1.2,q[:,1]+2.4; r=hypot(x,y);a=degrees(arctan2(y,x))%360
    R=[]
    for b in range(0,360,15):
        k=(abs((a-b+180)%360-180)<2)&(r>12)&(r<37); 
        if k.sum()<5: R.append(nan);continue
        h,e=histogram(r[k],arange(12,37,.25)); R.append(e[h.argmax()]+.125)
    print(z,array(R))

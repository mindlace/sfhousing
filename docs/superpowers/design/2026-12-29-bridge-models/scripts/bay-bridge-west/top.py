import sys,os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from bb import *
T={'W2':-1083.7,'W3':-379.3,'W5':379.3,'W6':1083.7}
def pk(v,lo,hi,mn,b=.1):
  h,e=np.histogram(v,np.arange(lo,hi,b)); return [(round(float(e[k]+b/2),2),int(h[k])) for k in range(1,len(h)-1) if h[k]>=mn and h[k]>=h[k-1] and h[k]>h[k+1]]
def ext(a): return [round(float(v),2) for v in np.percentile(a,[.5,99.5])] if len(a) else None
def slope_detail(n,x0):
  # diagonal thickness: points between y 3 and 7 on the X whose centre-top is zc
  pass
f,ax=plt.subplots(4,4,figsize=(30,26))
for j,(n,x0) in enumerate(T.items()):
  zt=143 if n in('W2','W6') else 156.5; x,y,z,c=sl(x0-32,x0+32)
  print('==',n)
  for sg in(1,-1):
    q=(abs(y*sg-10.1)<1.0)&(abs(x-x0)<4)&(z>zt-8); print('housing',sg,pk(z[q],zt-8,zt+5,25))
    q=(abs(y*sg-10.1)<2.5)&(abs(x-x0)<8)&(z>zt-.4)&(z<zt+.8); print('  top plan x',ext(x[q]-x0),'y',ext(y[q]*sg),q.sum())
  q=(abs(y)<2)&(abs(x-x0)<6)&(z>zt-.3); print('centre',pk(z[q],zt-.5,zt+6,15),'plan',ext(x[q]-x0),ext(y[q]),'max',np.sort(z[q])[-5:])
  q=(abs(x-x0)<20)&(abs(y)<40)&(z>zt-8); print('top 12 in tower',np.sort(z[q])[-12:])
  # platform
  zp=136.75 if zt==143 else 150.4
  q=(abs(z-zp)<.3)&(abs(x-x0)<6)&(abs(y)<16); print('platform',round(float(np.median(z[q])),2),'x',ext(x[q]-x0),'y',ext(y[q]),q.sum())
  zs=141.6 if zt==143 else 155.1
  q=(abs(z-zs)<.15)&(abs(x-x0)<6)&(abs(y)<8); print('top strut',round(float(np.median(z[q])),2),'x',ext(x[q]-x0),q.sum())
  # piers
  for lo,hi in((11.6,12.15),(9.8,10.3),(7.1,7.7),(5.6,6.1),(3.6,4.2)):
    q=(z>lo)&(z<hi)&(abs(x-x0)<30)&(abs(y)<45); print('pier level',lo,hi,'med',round(float(np.median(z[q])),2) if q.any() else None,'x',ext(x[q]-x0),'y',ext(y[q]),q.sum())
  for i,(lo,hi) in enumerate(((2,6.3),(6.3,9),(9,12.6))):
    q=(z>lo)&(z<hi); den(ax[j,i],x[q]-x0,y[q],(-30,30),(-40,40),.2); ax[j,i].set_title(f'{n} z{lo}-{hi}'); ax[j,i].grid(alpha=.3)
  q=z<14; den(ax[j,3],y[q],z[q],(-45,45),(-2,14),.1,'auto'); ax[j,3].grid(alpha=.3); ax[j,3].set_title('across'); ax[j,3].set_yticks(range(-2,15))
plt.tight_layout(); plt.savefig(D+'/piers.png',dpi=50)

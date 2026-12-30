import {open,sharp} from './lib.mjs';const x=await open();
// 2560 px frames brought to 1280, so the least widths are doubled: on the 1280 px picture they are the recommended 1.5 and 1
const F={cable:3,rope:2,fadeR:1,truss:2,fadeT:1,brace:2};
const S=async(n,o,crop)=>{let b=await x.img({...F,...o});if(crop)b=await sharp(b).extract(crop).toBuffer();const i=await sharp(b).removeAlpha().resize({width:1280,kernel:'lanczos3'}).png({compressionLevel:9}).toFile('fig/'+n+'.png');console.log(n,i.width,i.height,Math.round(i.size/1024)+' KB')};
await S('golden-gate-air',{id:'gg',zoom:14.75,pitch:66,bearing:302,at:[-60,0,60]},{left:0,top:200,width:2560,height:1240});
await S('golden-gate-tower',{id:'gg',zoom:16.85,pitch:68,bearing:314,at:[-850,0,95]});
await S('bay-bridge-air',{id:'bb',zoom:14.42,pitch:64,bearing:345,at:[-130,0,40]},{left:0,top:240,width:2560,height:1140});
await S('bay-bridge-tower',{id:'bb',zoom:17.0,pitch:68,bearing:350,at:[215,0,80]});
await S('dark',{id:'bb',theme:'dark',zoom:16.1,pitch:67,bearing:340,at:[190,0,75]});
const w=212,h=150,k=3,T=[];for(const q of[{cable:0,rope:0,fadeR:0,truss:0,fadeT:0,brace:0},{cable:1.5,rope:1,truss:1,brace:1}]){const b=await sharp(await x.img({...F,...q,id:'gg',zoom:13,pitch:60,bearing:300,at:[-690,0,90]})).extract({left:1280-w/2,top:800-h/2,width:w,height:h}).toBuffer();T.push(await sharp(b).removeAlpha().resize({width:w*k,height:h*k,kernel:'nearest'}).png().toBuffer())}
const i=await sharp({create:{width:1280,height:h*k,channels:3,background:'#ffffff'}}).composite([{input:T[0],left:0,top:0},{input:T[1],left:1280-w*k,top:0}]).png({compressionLevel:9}).toFile('fig/cables-far.png');console.log('cables-far',i.width,i.height,i.size);
console.log(JSON.stringify(await x.p.evaluate(()=>['gg','bb'].map(i=>counts(i)))));
await x.b.close();

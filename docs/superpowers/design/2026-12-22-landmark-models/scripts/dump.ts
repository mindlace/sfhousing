import {writeFileSync} from 'node:fs';
import {sutroModel} from '/home/user/sfhousing/src/lib/map/landmarks/sutro';
import {salesforceModel} from '/home/user/sfhousing/src/lib/map/landmarks/salesforce';
import {transamericaModel} from '/home/user/sfhousing/src/lib/map/landmarks/transamerica';
for(const [n,f] of Object.entries({sutro:sutroModel,salesforce:salesforceModel,transamerica:transamericaModel})){const m=f();writeFileSync(`/tmp/w/${n}.json`,JSON.stringify({p:[...m.positions],i:[...m.indices]}));writeFileSync(`/tmp/w/page/${n}.json`,JSON.stringify([{p:[...m.positions].map(v=>+v.toFixed(2)),n:[...m.normals].map(v=>+v.toFixed(3)),i:[...m.indices]}]));console.log(n,m.indices.length/3)}

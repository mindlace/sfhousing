import {DuckDBInstance} from '@duckdb/node-api';
import fs from 'fs';
const D=process.cwd()+'/', S=n=>D+'src/'+fs.readdirSync(D+'src').find(f=>f.includes(n));
const db=await (await DuckDBInstance.create(D+'l.duckdb')).connect();
const q=async s=>(await db.runAndReadAll(s)).getRowObjectsJS();
await db.run('LOAD spatial');
const pf=fs.readdirSync(D+'src').filter(f=>f.startsWith('datasf-parcels-')).map(f=>D+'src/'+f);
const T=(g)=>`ST_Transform(${g},'OGC:CRS84','EPSG:7131',always_xy:=true)`;
await db.run(`create or replace table par as ${pf.map(f=>`select mapblklot, ${T('geom')} g from ST_Read('${f}') where active`).join(' union all ')}`);
await db.run(`create or replace table ml as select mapblklot, ST_Union_Agg(g) g from (select distinct mapblklot,g from par) group by 1`);
await db.run(`create or replace table fp as select id, ${T('geom')} g from read_parquet('${S('overture-buildings')}')`);
// examples
await db.run(`create or replace table ex as select l.mapblklot id, l.units, l.stories, l.built_min, l.built_max, l.ncom, l.nres, m.g, ST_Area(m.g) a from lots l join ml m using(mapblklot) where l.units>=3 and l.nres>0 and ((l.built_min>=1990 and l.units>=5) or (l.units between 3 and 12 and l.built_min>=2000)) and l.built_max<=2021`);
await db.run(`create or replace table exb as select e.id, f.id bid, ST_Intersection(f.g,e.g) g, ST_Area(ST_Intersection(f.g,e.g))/ST_Area(f.g) shr from ex e join fp f on ST_Intersects(e.g,f.g) where ST_Area(ST_Intersection(f.g,e.g))>15 and ST_Area(ST_Intersection(f.g,e.g))/ST_Area(f.g)>0.3`);
const rows=await q(`select x.id, x.bid, b.k, b.src, b.base_m, b.height_m, ST_AsGeoJSON(case when b.geom is null then x.g else ST_Intersection(ST_GeomFromWKB(b.geom),x.g) end) gj from exb x join read_parquet('${S('boxes_boxes')}') b on b.bid=x.bid where b.src<>'front'`);
const ex=await q(`select id, units, stories, built_min, ncom, a, ST_AsGeoJSON(g) gj from ex`);
// parcels near examples, to tell street edges from shared ones
const near=await q(`select distinct m.mapblklot id, ST_AsGeoJSON(m.g) gj from ml m join ex e on ST_DWithin(m.g,e.g,14)`);
const N=x=>typeof x==='bigint'?Number(x):x;
const ser=a=>a.map(r=>Object.fromEntries(Object.entries(r).map(([k,v])=>[k,k==='gj'?JSON.parse(v):N(v)])));
fs.writeFileSync('ex.json',JSON.stringify({ex:ser(ex),boxes:ser(rows),near:ser(near)}));
console.log(ex.length,rows.length,new Set(rows.map(r=>r.id)).size,near.length);

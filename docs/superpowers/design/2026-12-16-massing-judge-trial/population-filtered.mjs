import {DuckDBInstance} from '@duckdb/node-api';
const db=await (await DuckDBInstance.create(process.cwd()+'/l.duckdb')).connect(); await db.run('LOAD spatial');
const q=async s=>(await db.runAndReadAll(s)).getRowObjectsJS().map(r=>Object.fromEntries(Object.entries(r).map(([k,v])=>[k,typeof v=='bigint'?Number(v):v])));
await db.run(`attach '../homes-fit/w.duckdb' as w (read_only)`);
await db.run(`create or replace table rh as select distinct m.mapblklot id from w.roll r join (select distinct mapblklot,blklot from w.par) m on m.blklot=r.parcel_number where r.closed_roll_year='2025' and r.property_class_code='RH'`);
const ok="(nres>0 or id in (select id from rh)) and fa/units between 15 and 320";
console.table(await q(`select era, count(*) n, count(*) filter(fa<500) s, count(*) filter(fa>=500 and fa<3000) m, count(*) filter(fa>=3000 and fa<10000) l, count(*) filter(fa>=10000) xl, count(*) filter(top>=42) tall42, count(*) filter(fa>=3000 and ar>=1500) big_big, round(median(fa/units) filter(fa>=3000)) med from a join ash using(id) where ${ok} group by rollup(era) order by 1 nulls last`));
console.table(await q(`select era, count(*) filter(nres=0 and id not in (select id from rh)) wrong_use, count(*) filter((nres>0 or id in (select id from rh)) and fa/units>320) too_big, count(*) filter((nres>0 or id in (select id from rh)) and fa/units<15) too_small from a join ash using(id) where fa>=3000 group by 1 order by 1`));

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {Store} from '../server/store.mjs';
import {createApp} from '../server/main.mjs';
import {loadCatalog,defaultDnsConfig,dnsmasqConfig} from '../server/dns-service.mjs';

// Synthetic storage stays under .local and never touches a configured cache.
const rowCount=Number(process.env.BENCH_ROWS||1000000);
assert.ok(Number.isInteger(rowCount)&&rowCount>=1000&&rowCount<=5000000);
const local=path.resolve('.local');fs.mkdirSync(local,{recursive:true});
const root=fs.mkdtempSync(path.join(local,'bench-'));
const cache=path.join(root,'cache'),logs=path.join(root,'logs');
fs.mkdirSync(cache);fs.mkdirSync(logs);
const app=createApp({data:path.join(root,'manager'),cache,logs,origin:'http://127.0.0.1',allowHostMismatch:true,addresses:'192.168.1.10'});
const store=app.store;
const report={testedAt:new Date().toISOString(),version:JSON.parse(fs.readFileSync('package.json','utf8')).version,node:process.version,platform:process.platform,cpu:os.cpus()[0]?.model,rowCount,synthetic:true,results:{}};
const stats=values=>{const n=[...values].sort((a,b)=>a-b);return {samples:n.length,p50Ms:+n[Math.floor(n.length*.5)].toFixed(3),p95Ms:+n[Math.min(n.length-1,Math.floor(n.length*.95))].toFixed(3),maxMs:+n.at(-1).toFixed(3)};};
function measure(name,fn,count=40){const values=[];fn();for(let n=0;n<count;n++){const t=performance.now();fn();values.push(performance.now()-t);}report.results[name]=stats(values);}
try{
 for(let n=0;n<100;n++)store.item({id:'item-'+n,service:n%2?'steam':'xboxlive',product:'product-'+n,version:'Unknown',kind:'depot',title:'Fixture '+n});
 const started=performance.now();
 const insert=store.db.prepare(`WITH RECURSIVE n(x) AS (VALUES(CAST(? AS INTEGER)) UNION ALL SELECT x+1 FROM n WHERE x<?) INSERT INTO files SELECT printf('%032x',x),'00/00/'||printf('%032x',x),'item-'||CAST(x%100 AS INTEGER),1048576,1,'1','key','fixture' FROM n`);
 for(let n=1;n<=rowCount;n+=10000){store.db.exec('BEGIN');try{insert.run(n,Math.min(n+9999,rowCount));store.db.exec('COMMIT');}catch(e){store.db.exec('ROLLBACK');throw e;}await new Promise(r=>setImmediate(r));}
 report.seedMs=+(performance.now()-started).toFixed(3);
 assert.deepEqual({...store.summary().disk},{files:rowCount,bytes:rowCount*1048576});
 const now=Date.now(),event=store.db.prepare('INSERT INTO events(time,service,client,item_id,status,bytes,cache) VALUES(?,?,?,?,?,?,?)');
 store.db.exec('BEGIN');for(let n=0;n<20000;n++)event.run(now-(n%100)*1000,'steam','192.168.1.'+(n%20+20),'item-'+(n%100),200,1048576,n%3?'HIT':'MISS');store.db.exec('COMMIT');
 measure('diskTotals',()=>store.db.prepare('SELECT files,bytes FROM inventory_totals WHERE id=1').get(),100);
 measure('library100Rows',()=>store.library());
 measure('filteredLibrary',()=>store.library({q:'Fixture 9',service:'steam'}));
 measure('activity20000Events',()=>store.activity({now}),10);
 measure('overviewWithActivity',()=>store.summary(),10);
 measure('cleanupPreview',()=>store.plan(['item-0','item-1']),20);
 const {services}=loadCatalog(),config=defaultDnsConfig(services,['192.168.1.10']);
 measure('dnsRulesAllServices',()=>dnsmasqConfig(config,services,['192.168.1.10']),100);
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
 const base=`http://127.0.0.1:${app.server.address().port}`;
 for(const route of ['/api/overview','/api/library','/api/services','/api/dns/service']){
  const samples=[];for(let n=0;n<20;n++){const t=performance.now();const response=await fetch(base+route);assert.equal(response.status,200);await response.arrayBuffer();samples.push(performance.now()-t);}report.results['http'+route]=stats(samples);
 }
 const plan=store.plan(['item-0','item-1']);assert.ok(plan.files>0);assert.equal(plan.files,store.db.prepare('SELECT COUNT(*) n FROM files WHERE item_id IN (?,?)').get('item-0','item-1').n);report.preview={files:plan.files,bytes:plan.bytes,storedBytes:Buffer.byteLength(JSON.stringify(store.get('plan:'+plan.id)))};
 store.db.prepare('UPDATE files SET item_id=?,size=? WHERE hash=?').run('item-2',2097152,'1'.padStart(32,'0'));
 const sum=store.db.prepare('SELECT COUNT(*) files,SUM(size) bytes FROM files').get();assert.deepEqual({...store.summary().disk},{...sum});
 report.integrity='Synthetic indexed totals match a full SQL recount after resize/regroup';
 report.databaseBytes=fs.statSync(path.join(root,'manager','library.sqlite')).size;
 const output=path.resolve(process.env.BENCH_REPORT||'.local/bench-results.json');fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify(report,null,2));
}finally{
 await app.stop();
 // The only removable tree is the fixture created above inside this repository.
 if(root.startsWith(local+path.sep))fs.rmSync(root,{recursive:true,force:true});
}

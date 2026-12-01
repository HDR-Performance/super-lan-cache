import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {Store} from '../server/store.mjs';

const local=path.resolve('.local');fs.mkdirSync(local,{recursive:true});
const root=fs.mkdtempSync(path.join(local,'bench-files-')),cache=path.join(root,'cache'),logs=path.join(root,'logs');
fs.mkdirSync(cache);fs.mkdirSync(logs);
const files=[];let store;
const report={testedAt:new Date().toISOString(),platform:process.platform,scope:'1,000 small NGINX-format fixture files on local disk; simulated engine stop/start; no production data',results:{}};
try{
 for(let n=0;n<1000;n++){
  const key=`steam/depot/${100+n%5}/chunk/${n}bytes=0-1048575`,hash=createHash('md5').update(key).digest('hex'),dir=path.join(cache,hash.slice(-2),hash.slice(-4,-2));fs.mkdirSync(dir,{recursive:true});
  const target=path.join(dir,hash);fs.writeFileSync(target,Buffer.concat([Buffer.alloc(340),Buffer.from(`\nKEY: ${key}\nHTTP/1.1 200 OK\r\n\r\n`),Buffer.alloc(1024,71)]));files.push({hash,target,depot:100+n%5});
 }
 store=new Store(path.join(root,'manager'),cache,logs);
 let t=performance.now();let scan=await store.scan();report.results.firstScan={ms:+(performance.now()-t).toFixed(2),files:scan.files,errors:scan.errors};assert.equal(scan.state,'complete');assert.equal(scan.files,1000);
 t=performance.now();scan=await store.scan();report.results.unchangedRescan={ms:+(performance.now()-t).toFixed(2),files:scan.files,errors:scan.errors};assert.equal(scan.files,1000);
 const keep=files.filter(f=>f.depot===100).slice(0,10);store.importManifests({versions:[{id:'keep',title:'Shared fixture',version:'2',complete:true,hashes:keep.map(f=>f.hash)}]});
 const ids=store.library().rows.filter(r=>['depot:100','depot:101','depot:102'].includes(r.product)).map(r=>r.id);
 t=performance.now();const plan=store.plan(ids);report.results.preview={ms:+(performance.now()-t).toFixed(2),files:plan.files,protected:plan.protectedCount};assert.equal(plan.files,590);assert.equal(plan.protectedCount,10);
 const changed=files.find(f=>f.depot===101);fs.appendFileSync(changed.target,'changed after preview');
 const engine={enabled:true,busy:false,stops:0,starts:0,stop:async()=>{engine.stops++;},start:async()=>{engine.starts++;}};
 t=performance.now();await store.execute(plan.id,engine);while(store.mutating)await new Promise(r=>setTimeout(r,2));const elapsed=performance.now()-t,job=store.jobs().find(j=>j.type==='cleanup');assert.equal(job.state,'complete');assert.equal(job.details.deleted,589);assert.equal(job.details.skipped,1);assert.equal(engine.stops,1);assert.equal(engine.starts,1);assert.ok(fs.existsSync(changed.target));assert.ok(keep.every(f=>fs.existsSync(f.target)));
 report.results.cleanup={ms:+elapsed.toFixed(2),deleted:job.details.deleted,skippedChanged:job.details.skipped,protected:10,filesPerSecond:+(job.details.deleted*1000/elapsed).toFixed(1),engineStops:engine.stops,engineStarts:engine.starts};
 scan=await store.scan();assert.equal(scan.state,'complete');assert.equal(scan.files,411);assert.equal(store.summary().disk.files,411);
 report.results.finalInventory={files:scan.files,errors:scan.errors};report.integrity='Selected fixtures removed; shared references, changed files and unselected depots preserved';
 fs.writeFileSync(path.resolve(process.env.BENCH_REPORT||'.local/bench-files-results.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
}finally{store?.close();if(root.startsWith(local+path.sep))fs.rmSync(root,{recursive:true,force:true});}

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {DnsSidecar,defaultDnsConfig,validateDnsConfig} from '../server/dns-service.mjs';

function fixture({conflict=false}={}){
 const data=fs.mkdtempSync(path.join(os.tmpdir(),'lancache-dns-life-')),children=[];let now=Date.now();
 const sidecar=new DnsSidecar({data,addresses:['192.168.1.10'],clock:()=>now,runTest:()=>({status:0}),launch:()=>{
  const child=new EventEmitter();child.pid=100+children.length;child.exitCode=null;child.stderr=new PassThrough();
  child.kill=()=>{child.exitCode=0;queueMicrotask(()=>child.emit('exit',0));return true;};children.push(child);
  if(conflict)setTimeout(()=>{child.stderr.write('failed to create listening socket: Address already in use');child.exitCode=2;child.emit('exit',2);},10);
  return child;
 }});
 const write=(revision,enabled)=>fs.writeFileSync(sidecar.configFile,JSON.stringify({...defaultDnsConfig(sidecar.services,sidecar.addresses),revision,enabled}));
 return {data,sidecar,children,write,advance:()=>{now+=40000;},cleanup:async()=>{await sidecar.stop();fs.rmSync(data,{recursive:true,force:true});}};
}
test('overlapping DNS polls launch one process and shutdown waits for startup',async()=>{
 const f=fixture();try{f.write(1,true);await Promise.all([f.sidecar.reconcile(),f.sidecar.reconcile(),f.sidecar.reconcile()]);assert.equal(f.children.length,1);assert.equal(f.sidecar.lastStatus.state,'running');f.write(2,false);await f.sidecar.reconcile();assert.equal(f.children[0].exitCode,0);assert.equal(f.sidecar.lastStatus.state,'off');f.write(3,true);const starting=f.sidecar.reconcile();await f.sidecar.stop();await starting;assert.equal(f.sidecar.child,null);assert.equal(f.sidecar.lastStatus.state,'off');assert.ok(f.children.every(c=>c.exitCode!==null));}finally{await f.cleanup();}
});
test('DNS conflict remains visible with a fresh status heartbeat',async()=>{
 const f=fixture({conflict:true});try{f.write(1,true);await f.sidecar.reconcile();assert.equal(f.sidecar.lastStatus.state,'conflict');const old=f.sidecar.lastStatus.updatedAt;f.advance();f.sidecar.refreshStatus();assert.equal(f.sidecar.lastStatus.state,'conflict');assert.notEqual(f.sidecar.lastStatus.updatedAt,old);assert.equal(f.sidecar.lastStatus.ready,false);}finally{await f.cleanup();}
});
test('corrupt DNS settings stop the managed process and report an error instead of silently disabling',async()=>{
 const f=fixture();try{f.write(1,true);await f.sidecar.reconcile();fs.writeFileSync(f.sidecar.configFile,'{bad');await f.sidecar.reconcile();assert.equal(f.sidecar.lastStatus.state,'error');assert.equal(f.sidecar.child,null);assert.equal(f.children[0].exitCode,0);assert.match(f.sidecar.lastStatus.message,/cannot be read/);f.write(1,true);await f.sidecar.reconcile();assert.equal(f.sidecar.lastStatus.state,'running');assert.equal(f.children.length,2);f.write(2,false);await f.sidecar.reconcile();assert.equal(f.sidecar.lastStatus.state,'off');}finally{await f.cleanup();}
});
test('DNS configuration rejects non-finite, fractional and negative revisions',()=>{
 const config={revision:0,enabled:false,listenAddress:'192.168.1.10',upstreams:['1.1.1.1'],selectedServices:['steam']},services=[{id:'steam',rules:[]}];
 for(const revision of [NaN,Infinity,-1,.5])assert.throws(()=>validateDnsConfig({...config,revision},services,['192.168.1.10']),/revision/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Engine} from '../server/engine.mjs';
import {createApp} from '../server/main.mjs';

function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lancache-bypass-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const data=path.join(dir,'manager'),root=path.join(dir,'nginx');
 const templates=fileURLToPath(new URL('../vendor/monolithic/overlay/etc/nginx/',import.meta.url));
 const commands=[];
 const engine=new Engine({data,root,templates,enabled:true,env:{},command:async (bin,args)=>commands.push([bin,...args])});
 for(const [file,content] of Object.entries(engine.render(engine.saved.values))){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,content);
 }
 const rootLocation=path.join(root,'sites-available/cache.conf.d/10_root.conf');
 return {engine,commands,dir,data,root,templates,rootLocation};
}

test('cache bypass API applies to the real config, persists, and restores cached routing',async t=>{
 const f=fixture(t);
 const verified=[];
 f.engine.verifyCacheMode=async enabled=>verified.push(enabled);
 const app=createApp({data:f.data,cache:f.dir,logs:f.dir,engine:f.engine,origin:'http://127.0.0.1',allowHostMismatch:true});
 await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
 const url=`http://127.0.0.1:${app.server.address().port}/api/settings`;
 const toggle=(enabled,revision)=>fetch(`${url}/cache-bypass`,{
  method:'POST',headers:{'Content-Type':'application/json','X-LanCache-Request':'1'},body:JSON.stringify({enabled,revision})
 });
 try{
  const original=fs.readFileSync(f.rootLocation,'utf8');
  assert.equal((await (await fetch(url)).json()).cacheBypass,false);
  assert.equal((await toggle('true',0)).status,400);
  assert.equal((await toggle(true,1)).status,400);
  const enabled=await toggle(true,0);
  assert.equal(enabled.status,200);assert.equal((await enabled.json()).cacheBypass,true);
  const activeConfig=fs.readFileSync(f.rootLocation,'utf8');
  assert.match(activeConfig,/proxy_cache off;/);
  assert.match(activeConfig,/proxy_buffering off;/);
  assert.doesNotMatch(activeConfig,/root\/\*\.conf|20_cache\.conf|slice_range/);
  assert.match(fs.readFileSync(path.join(f.root,'upstream-buffering.conf'),'utf8'),/proxy_buffering off;/);
  const reopened=new Engine({data:f.data,root:f.root,templates:f.templates,env:{}});
  assert.equal(reopened.state().cacheBypass,true);
  assert.equal(reopened.render(reopened.state().values)[f.rootLocation],activeConfig);
  assert.equal((await toggle(true,1)).status,200);
  assert.equal((await toggle(false,1)).status,200);
  assert.equal(fs.readFileSync(f.rootLocation,'utf8'),original);
  assert.deepEqual(verified,[true,false]);
  assert.deepEqual(f.commands,[['nginx','-t'],['nginx','-s','reload'],['nginx','-t'],['nginx','-s','reload']]);
 }finally{await app.stop();}
});

test('failed cache-mode acknowledgement restores the prior config and saved revision',async t=>{
 const f=fixture(t);
 const original=fs.readFileSync(f.rootLocation,'utf8');
 const verified=[];
 f.engine.verifyCacheMode=async enabled=>{
  verified.push(enabled);
  if(enabled)throw Error('simulated acknowledgement timeout');
 };
 await assert.rejects(f.engine.setCacheBypass(true,0),/acknowledgement timeout/);
 assert.equal(fs.readFileSync(f.rootLocation,'utf8'),original);
 assert.match(fs.readFileSync(path.join(f.root,'cache-mode-health.conf'),'utf8'),/Mode cache always/);
 assert.deepEqual(verified,[true,false]);
 assert.equal(f.engine.state().cacheBypass,false);
 assert.equal(f.engine.state().revision,0);
 assert.equal(f.engine.busy,false);
});

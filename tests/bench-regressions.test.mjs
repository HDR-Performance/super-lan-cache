import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../server/store.mjs';
import {createApp} from '../server/main.mjs';

test('resizing and regrouping an indexed file together keeps every resident total accurate after restart',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'lancache-totals-'));
 let store;
 try{
  store=new Store(root,root,root);
  for(const id of ['a','b'])store.item({id,service:'steam',product:id,version:'Unknown',kind:'depot',title:id});
  const hash='0'.repeat(32);
  store.db.prepare('INSERT INTO files VALUES(?,?,?,?,?,?,?,?)').run(hash,'00/00/'+hash,'a',100,1,'1','key','g');
  store.db.prepare('UPDATE files SET item_id=?,size=? WHERE hash=?').run('b',200,hash);
  assert.deepEqual({...store.summary().disk},{files:1,bytes:200});
  assert.equal(store.library().rows.find(r=>r.id==='a').resident_bytes,0);
  assert.equal(store.library().rows.find(r=>r.id==='b').resident_bytes,200);
  store.close();store=new Store(root,root,root);
  assert.equal(store.summary().disk.bytes,200);
  store.db.prepare('DELETE FROM files WHERE hash=?').run(hash);
  assert.deepEqual({...store.summary().disk},{files:0,bytes:0});
 }finally{store?.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('upgrade repairs totals left by the old simultaneous resize/regroup trigger',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'lancache-totals-upgrade-'));let store;
 try{
  store=new Store(root,root,root);
  for(const id of ['a','b'])store.item({id,service:'steam',product:id,version:'Unknown',kind:'depot',title:id});
  store.db.exec(`DROP TRIGGER files_total_resize;
   CREATE TRIGGER files_total_resize AFTER UPDATE OF size ON files WHEN OLD.item_id=NEW.item_id AND OLD.size<>NEW.size BEGIN
    UPDATE inventory_totals SET bytes=bytes+NEW.size-OLD.size WHERE id=1;
   END;`);
  const hash='0'.repeat(32);store.db.prepare('INSERT INTO files VALUES(?,?,?,?,?,?,?,?)').run(hash,'00/00/'+hash,'a',100,1,'1','key','g');
  store.db.prepare('UPDATE files SET item_id=?,size=? WHERE hash=?').run('b',200,hash);
  assert.equal(store.summary().disk.bytes,100);store.close();store=new Store(root,root,root);
  assert.equal(store.summary().disk.bytes,200);
  assert.equal(store.library().rows.find(r=>r.id==='b').resident_bytes,200);
 }finally{store?.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('shutdown drains an in-flight HTTPS log import before closing its database',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'lancache-shutdown-'));
 const logs=path.join(root,'logs');fs.mkdirSync(logs);
 fs.writeFileSync(path.join(logs,'stream-access.log'),`192.168.1.20 [${new Date().toISOString()}] TCP 200 download.epicgames.com 100 1 2.0\n`.repeat(100));
 const app=createApp({data:path.join(root,'manager'),cache:root,logs,origin:'http://127.0.0.1',addresses:'192.168.1.10',allowHostMismatch:true});
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
 const reading=app.store.ingestStream();const stopping=app.stop();await reading;await stopping;
 assert.equal(app.store.streamLogState.records,100);assert.equal(app.store.streamLogState.error,null);
 fs.rmSync(root,{recursive:true,force:true});
});

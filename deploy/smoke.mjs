import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import http from 'node:http';
const image=process.argv[2]||'super-lan-cache:ci';
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
const pause=()=>new Promise(r=>setTimeout(r,1000));
const base='http://127.0.0.1:20722';
async function api(route,data,expectedStatus=200){const r=await fetch(base+'/api/'+route,{method:data?'POST':'GET',headers:{Origin:base,'Content-Type':'application/json','X-LanCache-Request':'1'},body:data?JSON.stringify(data):undefined});assert.equal(r.status,expectedStatus,await r.clone().text());return r.json();}
try{
 docker('network','create','slc-ci');
 docker('run','-d','--name','slc-origin','--network','slc-ci','--entrypoint','node','-v',resolve('deploy/origin-fixture.mjs')+':/origin.mjs:ro',image,'/origin.mjs');
 const origin=docker('inspect','slc-origin','--format','{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}');
 docker('run','-d','--name','slc-cache','--network','slc-ci','-p','127.0.0.1:18080:80','-p','127.0.0.1:20722:20722','-e','GUI_PUBLIC_ORIGIN='+base,'-e','GUI_CACHE_IP=127.0.0.1','-e','CACHE_DISK_SIZE=2g','-e','CACHE_INDEX_SIZE=10m','-e','MIN_FREE_DISK=1g',image);
 let healthy=false;
 for(let n=0;n<120;n++){try{const r=await fetch(base+'/api/overview');if(r.ok&&(await r.json()).engine.healthy){healthy=true;break;}}catch{}await pause();}
 assert.ok(healthy,'Cache and GUI must become healthy');
 assert.equal((await api('session')).passwordRequired,false);
 assert.match(await (await fetch(base)).text(),/Super Lan-Cache/);
 assert.equal((await fetch(base+'/favicon.svg')).status,200);
 // Use an explicit HTTP Host header. fetch normalizes Host to the URL authority.
 const request=(chunk='release-test',headers={})=>new Promise((resolve,reject)=>{
  const req=http.get(`http://127.0.0.1:18080/depot/999999001/chunk/${chunk}`,{headers:{Host:origin,'User-Agent':'Valve/Steam HTTP Client 1.0',...headers}},res=>{
   const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}));res.on('error',reject);
  });req.setTimeout(30000,()=>req.destroy(Error('Origin timeout')));req.on('error',reject);
 });
 for(let n=0;n<2;n++){const r=await request();assert.equal(r.status,200);const b=r.body;assert.equal(b.length,3145728);assert.ok(b.every(v=>v===71));await pause();}
 assert.match(docker('exec','slc-cache','cat','/data/logs/access.log'),/"HIT"/);
 await api('index',{},202);
 let library;
 for(let n=0;n<60;n++){library=await api('library');if(library.rows.some(x=>x.product==='depot:999999001'&&x.resident_bytes>0))break;await pause();}
 assert.ok(library.rows.some(x=>x.product==='depot:999999001'&&x.resident_bytes>0),'Real files must appear in the inventory');
 for(let n=0;n<30;n++){if((await api('overview')).index.state==='complete')break;await pause();}
 // Exercise settings against the real supervisor and NGINX, then prove the
 // saved overrides survive a container restart on the same manager volume.
 const initial=await api('settings');assert.equal(initial.cacheBypass,false);
 const fileList=()=>docker('exec','slc-cache','find','/data/cache/cache','-type','f').split('\n').sort();
 const cachedFiles=fileList();assert.ok(cachedFiles.some(Boolean));
 const settings=await api('settings/cache-bypass',{enabled:true,revision:initial.revision});
 assert.equal(settings.cacheBypass,true);
 const bypassed=await request();
 assert.equal(bypassed.status,200);assert.equal(bypassed.headers['x-upstream-cache-status'],'BYPASS');
 assert.equal(bypassed.body.length,3145728);
 const range=await request('uncached-bypass-fixture',{Range:'bytes=123-999'});
 assert.equal(range.status,206);assert.equal(range.headers['content-range'],'bytes 123-999/3145728');assert.equal(range.body.length,877);
 assert.equal(range.headers['x-upstream-cache-status'],'BYPASS');
 assert.deepEqual(fileList(),cachedFiles,'Bypassed requests must write no cache files');
 const applied=await api('settings/apply',{revision:settings.revision,values:{...settings.values,NGINX_WORKER_PROCESSES:'1'}});
 assert.equal(applied.values.NGINX_WORKER_PROCESSES,'1');
 assert.equal(applied.cacheBypass,true);
 assert.match(docker('exec','slc-cache','cat','/etc/nginx/workers.conf'),/worker_processes 1;/);
 docker('restart','slc-cache');
 for(let n=0;n<120;n++){try{if((await api('overview')).engine.healthy)break;}catch{}await pause();}
 const restarted=await api('settings');assert.equal(restarted.values.NGINX_WORKER_PROCESSES,'1');
 assert.equal(restarted.cacheBypass,true);
 assert.equal((await request()).headers['x-upstream-cache-status'],'BYPASS');
 assert.equal((await api('settings/cache-bypass',{enabled:false,revision:restarted.revision})).cacheBypass,false);
 const reused=await request();assert.equal(reused.status,200);assert.equal(reused.headers['x-upstream-cache-status'],'HIT');
 assert.deepEqual(fileList(),cachedFiles,'Resume must reuse existing cache files');
 console.log('PASS: cache bypass streamed full and range responses, wrote no cache files, survived restart, and resumed with a HIT');
 await pause();
 // Only CI fixture data is selected. Verify real guarded deletion, engine
 // recovery, and an origin refetch after removing the cache entries.
 library=await api('library');const item=library.rows.find(x=>x.product==='depot:999999001');
 const plan=await api('cleanup/preview',{ids:[item.id],mode:'items'});assert.ok(plan.files>0);
 const cleanup=await api('cleanup/execute',{planId:plan.id,confirmation:'DELETE'},202);
 let completed;
 for(let n=0;n<60;n++){completed=(await api('overview')).jobs.find(j=>j.id===cleanup.job);if(completed&&['complete','failed'].includes(completed.state))break;await pause();}
 assert.equal(completed?.state,'complete',JSON.stringify(completed));assert.equal(completed.details.deleted,plan.files);
 assert.equal((await api('library')).rows.find(x=>x.id===item.id).file_count,0);
 assert.equal((await request()).body.length,3145728);
 // DNS listens solely inside its private CI container. The upstream fixture
 // makes forwarding deterministic and avoids dependence on public resolvers.
 docker('run','-d','--name','slc-dns-origin','--network','slc-ci','--entrypoint','node','-v',resolve('deploy/dns-origin-fixture.mjs')+':/dns-origin.mjs:ro',image,'/dns-origin.mjs');
 const dnsOrigin=docker('inspect','slc-dns-origin','--format','{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}');
 docker('run','-d','--name','slc-dns','--network','slc-ci','--volumes-from','slc-cache','--entrypoint','node','-e','GUI_CACHE_IP=127.0.0.1','-e','GUI_DATA=/data/manager','-v',resolve('deploy/dns-query-fixture.mjs')+':/dns-query.mjs:ro',image,'/opt/lancache-gui/server/dns-service.mjs');
 let dns=await api('dns/service');assert.equal(dns.config.enabled,false);
 await api('dns/service',{revision:dns.config.revision,enabled:true,listenAddress:'127.0.0.1',upstreams:[dnsOrigin],selectedServices:['xboxlive','blizzard']});
 for(let n=0;n<15;n++){dns=await api('dns/service');if(dns.status.ready)break;await pause();}
 assert.equal(dns.status.state,'running',JSON.stringify(dns.status));
 console.log(docker('exec','slc-dns','node','/dns-query.mjs'));
 await api('dns/service',{...dns.config,enabled:false});
 for(let n=0;n<15;n++){dns=await api('dns/service');if(dns.status.state==='off')break;await pause();}
 assert.equal(dns.status.state,'off');assert.equal((await api('overview')).engine.healthy,true);
 console.log('PASS: integrated engine, real MISS/HIT, indexing, settings/restart persistence, verified deletion/refetch and independent DNS lifecycle');
}finally{
 for(const name of ['slc-dns','slc-dns-origin','slc-cache','slc-origin']){try{console.log(docker('logs','--tail','30',name));}catch{}try{docker('rm','-fv',name);}catch{}}
 try{docker('network','rm','slc-ci');}catch{}
}

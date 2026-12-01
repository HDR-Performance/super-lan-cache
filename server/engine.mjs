import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {DEFAULTS,validateSettings,settingsInput} from './model.mjs';
const run=promisify(execFile);
const cacheModeFiles=['sites-available/cache.conf.d/10_root.conf','cache-mode-health.conf','upstream-buffering.conf'];
export function atomic(file,value){fs.mkdirSync(path.dirname(file),{recursive:true});const tmp=file+'.tmp';fs.writeFileSync(tmp,value,{mode:0o600});fs.renameSync(tmp,file);}
export class Engine{
 constructor({data,root='/etc/nginx',templates='/opt/lancache-gui/vendor/monolithic/overlay/etc/nginx',enabled=false,addresses=[],env=process.env,command=run}){
  this.data=data;this.root=root;this.templates=templates;this.enabled=enabled;this.addresses=addresses;this.command=command;this.restartRequired=false;
  this.defaults=Object.fromEntries(Object.entries(DEFAULTS).map(([k,v])=>[k,env[k]||v]));this.file=path.join(data,'engine-settings.json');
  this.saved=fs.existsSync(this.file)?JSON.parse(fs.readFileSync(this.file,'utf8')):{revision:0,values:this.defaults};
  this.saved.cacheBypass=this.saved.cacheBypass===true;
  this.saved.values=validateSettings(settingsInput(this.saved.values),addresses);this.busy=false;
 }
 state(){return {...this.saved,defaults:this.defaults,managed:this.enabled,sliceSize:'1m',configurationAuthority:'Persistent GUI overrides, applied at startup and after each validated change'};}
 render(values,cacheBypass=this.saved.cacheBypass){
  const files=['conf.d/20_proxy_cache_path.conf','sites-available/cache.conf.d/root/20_cache.conf','sites-available/cache.conf.d/10_root.conf','sites-available/upstream.conf.d/10_resolver.conf','stream-available/10_sni.conf'];
  return Object.fromEntries([
   ...files.map(file=>{
    let text=fs.readFileSync(path.join(this.templates,file),'utf8');
    for(const [key,value] of Object.entries(values))text=text.replaceAll(key,value);
    if(cacheBypass&&file==='sites-available/cache.conf.d/10_root.conf'){
     const base='/etc/nginx/sites-available/cache.conf.d/root';
     const common=['10_loop_detection','40_etags','90_upstream','99_debug_header','99_gnu'];
     const bypass=[...common.map(name=>`include ${base}/${name}.conf;`),
      'proxy_cache off;', 'proxy_buffering off;', 'proxy_ignore_headers X-Accel-Buffering;',
      'add_header X-Upstream-Cache-Status BYPASS always;'];
     text=text.replace(`include ${base}/*.conf;`,bypass.join('\n    '));
    }
    return [path.join(this.root,file),text];
   }),
   [path.join(this.root,'workers.conf'),`worker_processes ${values.NGINX_WORKER_PROCESSES};\n`],
   [path.join(this.root,'cache-mode-health.conf'),`add_header X-LanCache-Cache-Mode ${cacheBypass?'bypass':'cache'} always;\n`],
   [path.join(this.root,'upstream-buffering.conf'),cacheBypass?'proxy_buffering off;\nproxy_ignore_headers X-Accel-Buffering;\n':'proxy_buffering on;\n']
  ]);
 }
 async verifyCacheMode(enabled){
  const expected=enabled?'bypass':'cache';
  for(let attempt=0;attempt<20;attempt++){
   try{
    const response=await fetch('http://127.0.0.1/lancache-heartbeat',{
     headers:{Connection:'close'},signal:AbortSignal.timeout(500)
    });
    if(response.status===204&&response.headers.get('X-LanCache-Cache-Mode')===expected)return;
   }catch{/* A worker may still be starting. */}
   await delay(250);
  }
  throw Error(`NGINX did not confirm ${expected} mode`);
 }
 async setCacheBypass(enabled,revision){
  if(!this.enabled)throw Error('Cache bypass is available in the managed container only');
  if(this.busy)throw Error('Another maintenance job is running');
  if(revision!==this.saved.revision)throw Error('Settings changed. Reload before applying.');
  if(typeof enabled!=='boolean')throw Error('Cache bypass must be true or false');
  if(enabled===this.saved.cacheBypass)return this.state();
  this.busy=true;
  let reloadAttempted=false;
  const previous={};
  try{
   const rendered=this.render(this.saved.values,enabled);
   for(const name of cacheModeFiles){
    const file=path.join(this.root,name);
    previous[file]=fs.readFileSync(file,'utf8');
    atomic(file,rendered[file]);
   }
   await this.command('nginx',['-t'],{timeout:15000});
   reloadAttempted=true;
   await this.command('nginx',['-s','reload'],{timeout:15000});
   await this.verifyCacheMode(enabled);
   const next={...this.saved,cacheBypass:enabled,revision:revision+1,appliedAt:new Date().toISOString()};
   atomic(this.file,JSON.stringify(next));
   this.saved=next;
   return this.state();
  }catch(error){
   try{
    for(const [file,content] of Object.entries(previous))atomic(file,content);
    if(reloadAttempted){
     await this.command('nginx',['-s','reload'],{timeout:15000});
     await this.verifyCacheMode(this.saved.cacheBypass);
    }
   }catch(rollback){throw Error(`${error.message}; cache mode rollback failed: ${rollback.message}`);}
   throw error;
  }finally{this.busy=false;}
 }
 bootstrap(){const hash='/data/cache/CONFIGHASH';if(fs.existsSync(hash)&&!fs.readFileSync(hash,'utf8').includes('CACHE_SLICE_SIZE=1m;'))throw Error('Unsupported existing cache slice size; preserved without changes');for(const [file,text]of Object.entries(this.render(this.saved.values))){fs.writeFileSync(file,text);}if(!fs.existsSync(this.file))atomic(this.file,JSON.stringify(this.saved));}
 async status(){
  if(!this.enabled)return {healthy:false,mode:'development',reason:'Engine controls are unavailable outside the managed container'};
  try{const r=await fetch('http://127.0.0.1/lancache-heartbeat',{signal:AbortSignal.timeout(2500)});const s=await fetch('http://127.0.0.1:8080/nginx_status',{signal:AbortSignal.timeout(2500)}).then(x=>x.text());const m=s.match(/Active connections:\s*(\d+)[\s\S]*?Reading:\s*(\d+) Writing:\s*(\d+) Waiting:\s*(\d+)/);return {healthy:r.status===204,mode:'managed',connections:m?{active:+m[1],reading:+m[2],writing:Math.max(0,+m[3]-1),waiting:+m[4]}:null};}catch(e){return {healthy:false,mode:'managed',reason:e.message};}
 }
 async stop(){if(!this.enabled)throw Error('Engine control unavailable');const s=await this.status();if(!s.healthy||!s.connections)throw Error('Cannot establish engine activity; maintenance refused');if(s.connections.reading+s.connections.writing>0)throw Error('Downloads are active; retry when idle');this.restartRequired=true;await this.command('supervisorctl',['-c','/etc/supervisor/gui-control.conf','stop','nginx'],{timeout:100000});
  const procs=fs.readdirSync('/proc').filter(x=>/^\d+$/.test(x));if(procs.some(p=>{try{return fs.readFileSync(`/proc/${p}/comm`,'utf8').trim()==='nginx';}catch{return false;}}))throw Error('NGINX has not fully stopped; maintenance refused');
 }
 async start(){if((await this.status()).healthy){this.restartRequired=false;return;}await this.command('supervisorctl',['-c','/etc/supervisor/gui-control.conf','start','nginx'],{timeout:15000});for(let i=0;i<20;i++){if((await this.status()).healthy){this.restartRequired=false;return;}await new Promise(r=>setTimeout(r,500));}throw Error('NGINX did not become healthy');}
 async apply(input,revision){
  if(!this.enabled)throw Error('Engine controls are available in the managed container only');if(this.busy)throw Error('Another maintenance job is running');if(revision!==this.saved.revision)throw Error('Settings changed. Reload before applying.');
  const values=validateSettings(input,this.addresses);const generated=this.render(values),previous=Object.fromEntries(Object.keys(generated).map(f=>[f,fs.readFileSync(f,'utf8')]));this.busy=true;let stopped=false;
  try{
   for(const[f,t]of Object.entries(generated))fs.writeFileSync(f,t);
   await this.command('nginx',['-t'],{timeout:15000});
   // Stop only after configuration validates; old workers still use their original settings.
   await this.stop();stopped=true;
   const next={...this.saved,revision:this.saved.revision+1,values,appliedAt:new Date().toISOString()};
   atomic(this.file+'.previous',JSON.stringify(this.saved));atomic(this.file,JSON.stringify(next));
   await this.start();stopped=false;this.saved=next;return this.state();
  }catch(e){for(const[f,t]of Object.entries(previous))fs.writeFileSync(f,t);atomic(this.file,JSON.stringify(this.saved));if(stopped||this.restartRequired)try{await this.start();}catch(recovery){throw Error(`${e.message}; rollback restart failed: ${recovery.message}`);}throw e;
  }finally{this.busy=false;}
 }
}

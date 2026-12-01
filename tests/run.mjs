import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const local=path.join(root,'.local');fs.mkdirSync(local,{recursive:true});
const temp=fs.mkdtempSync(path.join(local,'test-run-'));
let code=1;
try{
 const files=fs.readdirSync(path.join(root,'tests')).filter(f=>f.endsWith('.test.mjs')).sort().map(f=>path.join(root,'tests',f));
 const result=spawnSync(process.execPath,['--test',...files],{cwd:root,stdio:'inherit',env:{...process.env,TMP:temp,TEMP:temp,TMPDIR:temp}});
 if(result.error)throw result.error;
 code=result.status??1;
}finally{if(temp.startsWith(local+path.sep))fs.rmSync(temp,{recursive:true,force:true});}
process.exitCode=code;

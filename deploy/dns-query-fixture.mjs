import assert from 'node:assert/strict';
import net from 'node:net';
import {Resolver} from 'node:dns/promises';
const resolver=new Resolver({timeout:2500,tries:2});resolver.setServers(['127.0.0.1']);
const targets=[['assets1.xboxlive.com','127.0.0.1'],['slc-ci.cdn.blizzard.com','127.0.0.1'],['forwarding.fixture.example','203.0.113.42']];
function skipName(packet,start){let p=start;while(packet[p]){if((packet[p]&0xc0)===0xc0)return p+2;p+=packet[p]+1;assert.ok(p<packet.length);}return p+1;}
async function tcpQuery(domain){
 const labels=Buffer.concat(domain.split('.').map(s=>Buffer.concat([Buffer.from([s.length]),Buffer.from(s)]))),header=Buffer.alloc(12);
 header.writeUInt16BE(0x5ac7,0);header.writeUInt16BE(0x0100,2);header.writeUInt16BE(1,4);
 const packet=Buffer.concat([header,labels,Buffer.from([0,0,1,0,1])]),prefix=Buffer.alloc(2);prefix.writeUInt16BE(packet.length);
 const response=await new Promise((resolve,reject)=>{
  const socket=net.createConnection({host:'127.0.0.1',port:53});let bytes=Buffer.alloc(0),finished=false;
  const fail=error=>{if(!finished){finished=true;socket.destroy();reject(error);}};
  socket.setTimeout(5000,()=>fail(Error('TCP DNS timed out')));socket.on('error',fail);
  socket.on('connect',()=>socket.write(Buffer.concat([prefix,packet])));
  socket.on('data',chunk=>{bytes=Buffer.concat([bytes,chunk]);if(bytes.length>=2&&bytes.length>=bytes.readUInt16BE(0)+2){finished=true;socket.destroy();resolve(bytes.subarray(2,bytes.readUInt16BE(0)+2));}});
  socket.on('end',()=>{if(!finished)fail(Error('Truncated TCP DNS response'));});
 });
 assert.equal(response.readUInt16BE(0),0x5ac7);assert.equal(response.readUInt16BE(2)&15,0);
 let position=skipName(response,12)+4;const answers=[];
 for(let n=0;n<response.readUInt16BE(6);n++){
  position=skipName(response,position);const type=response.readUInt16BE(position),size=response.readUInt16BE(position+8);position+=10;
  if(type===1&&size===4)answers.push([...response.subarray(position,position+4)].join('.'));position+=size;
 }
 return answers;
}
for(const [domain,expected] of targets){assert.ok((await resolver.resolve4(domain)).includes(expected),'UDP '+domain);assert.ok((await tcpQuery(domain)).includes(expected),'TCP '+domain);}
console.log('PASS: real dnsmasq exact routes, wildcard routes, independent forwarding, UDP and TCP');

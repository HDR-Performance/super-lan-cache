import dgram from 'node:dgram';
import net from 'node:net';
// Deterministic forwarding target on a private CI network. No host DNS port.
const server=dgram.createSocket('udp4');
function answer(packet){
 if(packet.length<17)return null;
 let end=12;while(end<packet.length&&packet[end])end+=packet[end]+1;
 end+=5;if(end>packet.length)return null;
 const question=packet.subarray(12,end),header=Buffer.alloc(12);
 header.writeUInt16BE(packet.readUInt16BE(0),0);header.writeUInt16BE(0x8180,2);header.writeUInt16BE(1,4);header.writeUInt16BE(1,6);
 const answer=Buffer.from([0xc0,0x0c,0,1,0,1,0,0,0,60,0,4,203,0,113,42]);
 return Buffer.concat([header,question,answer]);
}
server.on('message',(packet,peer)=>{const response=answer(packet);if(response)server.send(response,peer.port,peer.address);});
server.bind(53,'0.0.0.0',()=>console.log('Isolated CI DNS forwarding fixture ready'));
net.createServer(socket=>{
 let buffered=Buffer.alloc(0);socket.setTimeout(5000,()=>socket.destroy());socket.on('error',()=>{});
 socket.on('data',chunk=>{
  buffered=Buffer.concat([buffered,chunk]);
  while(buffered.length>=2&&buffered.length>=buffered.readUInt16BE(0)+2){
   const size=buffered.readUInt16BE(0),response=answer(buffered.subarray(2,size+2));buffered=buffered.subarray(size+2);
   if(response){const prefix=Buffer.alloc(2);prefix.writeUInt16BE(response.length);socket.write(Buffer.concat([prefix,response]));}
  }
 });
}).listen(53,'0.0.0.0');

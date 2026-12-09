'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const net=require('node:net');
const {spawn}=require('node:child_process');

async function freePort(){
  const listener=net.createServer();
  await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));
  const port=listener.address().port;
  await new Promise(resolve=>listener.close(resolve));
  return port;
}
async function waitForReady(port){
  const started=Date.now();
  while(Date.now()-started<7000){
    try { const res=await fetch('http://127.0.0.1:'+port+'/mcp',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
      if(res.status===401)return;
    }catch {}
    await new Promise(resolve=>setTimeout(resolve,80));
  }
  throw Error('Local MCP did not start');
}
test('loopback MCP requires bearer authentication and obeys approved roots',async(t)=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'gc-local-mcp-'));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const port=await freePort();
  const token='test-token-for-local-mcp-safely-randomized-1234567890123';
  const child=spawn(process.execPath,[path.join(__dirname,'..','local-mcp','server.js')],{
    env:{...process.env,GODCONTROL_LOCAL_PORT:String(port),GODCONTROL_LOCAL_TOKEN:token,GODCONTROL_READ_ROOTS:tmp,GODCONTROL_WRITE_ROOTS:tmp,GODCONTROL_ALLOWED_PROGRAMS:'git'},
    stdio:'ignore'
  });
  t.after(()=>child.kill());
  await waitForReady(port);
  const endpoint='http://127.0.0.1:'+port+'/mcp';
  const request=(body,auth)=>fetch(endpoint,{method:'POST',headers:{'content-type':'application/json',...(auth?{authorization:'Bearer '+auth}:{})},body:JSON.stringify(body)});
  assert.equal((await request({jsonrpc:'2.0',id:1,method:'initialize'},'wrong-token')).status,401);
  const init=await (await request({jsonrpc:'2.0',id:1,method:'initialize'},token)).json();
  assert.equal(init.result.serverInfo.name,'GodControl Windows MCP');
  const ping=await (await request({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'ping'}},token)).json();
  assert.equal(ping.result.structuredContent.online,true);
  const deny=await (await request({jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'fs_read',arguments:{path:path.join(os.tmpdir(),'outside-root.txt')}}},token)).json();
  assert.equal(deny.result.isError,true);
  assert.match(deny.result.structuredContent.error,/path|root/i);
  const call=async(name,args,id=10)=>(await (await request({jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:args}},token)).json()).result;
  const list=await (await request({jsonrpc:'2.0',id:4,method:'tools/list'},token)).json();
  const names=list.result.tools.map(x=>x.name);
  for (const n of ['read_file','read_multiple_files','write_file','create_directory','move_file','start_process','read_process_output','interact_with_process','force_terminate','list_sessions','list_processes','kill_process','shell_execute','get_device_policy']) assert.ok(names.includes(n),n);
  const real=await fs.realpath(tmp);
  const f=path.join(real,'dir','n.txt');
  assert.equal((await call('write_file',{path:f,content:'one\n'})).structuredContent.written,true);
  await call('write_file',{path:f,content:'two\n',mode:'append'});
  await call('fs_write',{path:path.join(real,'legacy.txt'),content:'L'});
  await call('fs_write',{path:path.join(real,'legacy.txt'),content:'M',mode:'append'});
  assert.equal(await fs.readFile(path.join(real,'legacy.txt'),'utf8'),'LM');
  const rf=(await call('read_file',{path:f,offset:1,length:1})).structuredContent;
  assert.equal(rf.content,'two');
  await call('create_directory',{path:path.join(real,'a','b')});
  await call('move_file',{source:f,destination:path.join(real,'a','b','m.txt')});
  assert.equal(await fs.readFile(path.join(real,'a','b','m.txt'),'utf8'),'one\ntwo\n');
  const eb=(await call('edit_block',{path:path.join(real,'a','b','m.txt'),old_text:'two',new_text:'2'})).structuredContent;
  assert.equal(eb.edited,true);
  const sr=(await call('search_content',{root:real,pattern:'^o\\w+',regex:true})).structuredContent;
  assert.equal(sr.matches[0].line,1);
  const sh=await call('shell_execute',{command:'echo hi'});
  assert.equal(sh.isError,true);
  assert.match(sh.structuredContent.error,/Shell execution is disabled/);
  const pol=(await call('get_device_policy',{})).structuredContent;
  assert.equal(pol.allowShell,false);
  const info=(await call('system_info',{})).structuredContent;
  assert.equal(info.agentVersion,require('../package.json').version);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
test('sessão persistente, HttpOnly, CSRF, logout, troca de senha e revogação após reinício',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'loja-session-')),base='http://127.0.0.1:17848';
 const env={...process.env,NODE_ENV:'test',LOJA_TEST_DB:dir,PORT:'17848',ADMIN_EMAIL:'admin@example.test',ADMIN_PASSWORD:'Senha-Admin-123456',APP_SECRET:'test-session-private-secret-abcdef012345',PAGBANK_TOKEN:'',MP_ACCESS_TOKEN:'',BASE_URL:'',RENDER_EXTERNAL_URL:'',PAYMENTS_LIVE_ENABLED:'false'};
 let child,logs='';
 async function start(overrides={}){
  child=spawn(process.execPath,['server.js'],{env:{...env,...overrides},stdio:['ignore','pipe','pipe']});
  child.stdout.on('data',x=>logs+=x);child.stderr.on('data',x=>logs+=x);
  for(let i=0;i<120;i++){try{if((await fetch(base+'/health')).ok)return;}catch{}await sleep(100);}
  throw Error('Não iniciou: '+logs);
 }
 async function stop(){if(child&&child.exitCode===null){child.kill();await once(child,'exit');}child=null;}
 async function req(route,{cookie,body,method,origin,header=true}={}){
  const r=await fetch(base+'/api/'+route,{method:method||(body?'POST':'GET'),headers:{...(header?{'X-Loja-Request':'1'}:{}),...(cookie?{Cookie:cookie}:{}),...(origin?{Origin:origin}:{}),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
  const set=r.headers.getSetCookie().at(-1)||'';
  return {status:r.status,data:await r.json(),set,cookie:set.split(';')[0]};
 }
 try{
  await start();
  const email='persistente@example.test',password='senha-inicial-123';
  assert.equal((await req('register',{body:{email,password},origin:'https://attacker.example'})).status,403);
  assert.equal((await req('register',{body:{email,password},header:false})).status,403);
  let a=await req('register',{body:{email,password,remember:true}});assert.equal(a.status,200);assert.equal(a.data.token,undefined);assert.match(a.set,/HttpOnly/i);assert.match(a.set,/SameSite=Lax/i);assert.match(a.set,/Max-Age=2592000/i);
  const original=a.cookie;
  let second=await req('login',{body:{email,password,remember:false}});assert.equal(second.status,200);assert.doesNotMatch(second.set,/Max-Age/i);
  const admin=await req('admin/login',{body:{email:env.ADMIN_EMAIL,password:env.ADMIN_PASSWORD,remember:true}});assert.equal(admin.status,200);assert.match(admin.set,/Max-Age=43200/i);
  assert.notEqual(original.split('=')[0],admin.cookie.split('=')[0]);
  assert.equal((await req('admin',{cookie:original})).status,401);
  assert.equal((await req('me',{cookie:admin.cookie})).status,401);
  await stop();await start();
  assert.equal((await req('me',{cookie:original})).data.email,email);
  assert.equal((await req('admin',{cookie:admin.cookie})).status,200);
  assert.equal((await req('logout',{cookie:original,body:{},origin:'https://attacker.example'})).status,403);
  assert.equal((await req('me',{cookie:original})).status,200);
  const changed=await req('account/password',{cookie:original,method:'PUT',body:{current:password,password:'senha-nova-123456'}});assert.equal(changed.status,200);
  assert.equal((await req('me',{cookie:original})).status,401);assert.equal((await req('me',{cookie:second.cookie})).status,401);
  assert.equal((await req('me',{cookie:changed.cookie})).status,200);
  assert.equal((await req('login',{body:{email,password}})).status,401);
  assert.equal((await req('logout',{cookie:changed.cookie,body:{}})).status,200);assert.equal((await req('me',{cookie:changed.cookie})).status,401);
  await stop();await start({ADMIN_PASSWORD:'Admin-Alterada-123456',RENDER_EXTERNAL_URL:'https://loja.example.test',PAGBANK_TOKEN:'fake-production-token-not-used',PAGBANK_ENV:'production'});
  assert.equal((await req('admin',{cookie:admin.cookie})).status,401);
  const secure=await req('login',{body:{email,password:'senha-nova-123456',remember:true}});
  assert.match(secure.set,/^__Host-loja-cliente-real=/);assert.match(secure.set,/Secure/i);assert.match(secure.set,/HttpOnly/i);
  assert.equal((await req('me',{cookie:secure.cookie})).status,200);
  // Nenhum token de produção habilita cobrança sem o opt-in.
  assert.equal((await req('store')).data.payments.pagbank,false);
 }catch(e){console.error(logs);throw e;}finally{await stop();await rm(dir,{recursive:true,force:true});}
});

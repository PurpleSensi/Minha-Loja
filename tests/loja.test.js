import test from 'node:test';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';

test('loja: catálogo, autenticação separada, configuração, PIX simulado, saldo e download', async () => {
 const dir=await mkdtemp(path.join(tmpdir(),'loja-test-'));
 const payments=new Map();
 const mock=createServer(async(req,res)=>{
  res.setHeader('Content-Type','application/json');
  if(req.method==='POST'){
   let body='';for await(const c of req)body+=c;const p=JSON.parse(body),id=String(payments.size+1);
   const payment={...p,id,currency_id:'BRL',status:'pending',point_of_interaction:{transaction_data:{qr_code:'pix-simulado',qr_code_base64:'aA=='}}};
   payments.set(id,payment);res.end(JSON.stringify(payment));
  } else {const p=payments.get(req.url.split('/').pop());res.end(JSON.stringify({...p,status:'approved'}));}
 });
 mock.listen(0,'127.0.0.1');await once(mock,'listening');
 const serverPort=17842,base='http://127.0.0.1:'+serverPort;
 const adminEmail='admin@example.test',adminPass='SenhaTeste-Longa-1234';
 const child=spawn(process.execPath,['server.js'],{env:{...process.env,ADMIN_EMAIL:adminEmail,ADMIN_PASSWORD:adminPass,APP_SECRET:'teste-local-segredo-0123456789abcdef',MP_ACCESS_TOKEN:'fake-local',MP_API:'http://127.0.0.1:'+mock.address().port,MP_WEBHOOK_SECRET:'fake-local-webhook',BASE_URL:'',PORT:String(serverPort),LOJA_TEST_DB:dir,NODE_ENV:'test',PAYMENTS_LIVE_ENABLED:'true'},stdio:['ignore','pipe','pipe']});
 let logs='';child.stdout.on('data',x=>logs+=x);child.stderr.on('data',x=>logs+=x);
 async function req(url,{method='GET',body,token,raw=false}={}){
  const r=await fetch(base+url,{method,headers:{'X-Loja-Request':'1',...(token?{Cookie:token}:{}),...(body?{'Content-Type':raw?'application/octet-stream':'application/json'}:{})},body:body?(raw?body:JSON.stringify(body)):undefined});
  const data=await(r.headers.get('content-type')?.includes('application/json')?r.json():r.text());const cookie=r.headers.getSetCookie().at(-1);if(cookie&&typeof data==='object'&&r.ok)data.token=cookie.split(';')[0];return {status:r.status,headers:r.headers,data};
 }
 try{
  for(let i=0;i<80;i++){try{if((await req('/api/store')).status===200)break;}catch{}await new Promise(r=>setTimeout(r,100));}
  const home=await req('/');assert.equal(home.status,200);assert.ok(!home.data.includes('/gestao'));assert.ok(!home.data.includes('Painel administrativo'));
  assert.equal((await req('/gestao')).status,200);assert.equal((await req('/api/admin')).status,401);
  assert.equal((await req('/api/login',{method:'POST',body:{email:adminEmail,password:adminPass}})).status,401);
  assert.equal((await req('/api/admin/login',{method:'POST',body:{email:adminEmail,password:'errada'}})).status,401);
  const adm=await req('/api/admin/login',{method:'POST',body:{email:adminEmail,password:adminPass}});assert.equal(adm.status,200);const a=adm.data.token;
  assert.equal((await req('/api/admin',{token:a})).status,200);assert.equal((await req('/api/me',{token:a})).status,401);
  const reg=await req('/api/register',{method:'POST',body:{email:'cliente@example.test',password:'Cliente123'}});assert.equal(reg.status,200);const u=reg.data.token;
  assert.equal((await req('/api/admin',{token:u})).status,401);assert.equal((await req('/api/admin/products',{method:'POST',token:u,body:{}})).status,401);
  assert.equal((await req('/api/register',{method:'POST',body:{email:adminEmail,password:'SenhaCliente123'}})).status,400);
  assert.equal((await req('/api/admin/settings',{method:'PUT',token:a,body:{name:'Loja Teste',color:'#16a34a',contact:'https://example.test'}})).status,200);
  const upload=await req('/api/admin/upload?name=teste.txt',{method:'POST',token:a,body:'conteudo-teste',raw:true});assert.equal(upload.status,200);
  const add=await req('/api/admin/products',{method:'POST',token:a,body:{name:'Produto Digital',category:'Arquivos',price:2,type:'file',content:upload.data.content}});assert.equal(add.status,200);
  const store=await req('/api/store');assert.equal(store.data.products.length,1);assert.ok(!('content' in store.data.products[0]));const productId=store.data.products[0].id;
  const recharge=await req('/api/orders',{method:'POST',token:u,body:{recharge:10,method:'pix'}});assert.equal(recharge.status,200);
  const me=await req('/api/me',{token:u});assert.equal(me.data.balance,1000);assert.equal(me.data.orders[0].status,'paid');
  const input={productId,method:'saldo',requestId:crypto.randomUUID()};
  const [order,dup]=await Promise.all([req('/api/orders',{method:'POST',token:u,body:input}),req('/api/orders',{method:'POST',token:u,body:input})]);assert.equal(order.status,200);assert.equal(dup.status,200);assert.equal(order.data.orderId,dup.data.orderId);
  const m=await req('/api/me',{token:u});assert.equal(m.data.balance,800);const o=m.data.orders.find(x=>x.title==='Produto Digital');assert.equal(o.status,'paid');
  const dl=await req('/api/download/'+o.id,{token:u});assert.equal(dl.status,200);assert.equal(dl.data,'conteudo-teste');
  assert.equal((await req('/api/download/'+o.id)).status,401);
  const other=(await req('/api/register',{method:'POST',body:{email:'outro@example.test',password:'Cliente123'}})).data.token;assert.equal((await req('/api/download/'+o.id,{token:other})).status,404);
  const edit=await req('/api/admin/products/'+productId,{method:'PUT',token:a,body:{name:'Novo nome',category:'Atualizado',description:'Descrição nova',price:3,type:'link',content:'https://example.test/download'}});assert.equal(edit.status,200);
  const updated=(await req('/api/store')).data.products[0];assert.equal(updated.name,'Novo nome');assert.equal(updated.price,300);assert.equal(updated.description,'Descrição nova');
  assert.equal((await req('/api/download/'+o.id,{token:u})).data,'conteudo-teste');
  assert.equal((await req('/api/admin/orders?q=cliente&status=paid',{token:a})).data.total,2);
  const totals=(await req('/api/admin',{token:a})).data.stats;assert.equal(totals.sales,200);assert.equal(totals.received,1000);
  assert.equal((await req('/api/admin/products/'+productId,{method:'DELETE',token:a})).status,200);
  assert.equal((await req('/api/store')).data.products.length,0);assert.equal((await req('/api/download/'+o.id,{token:u})).status,200);
  assert.equal((await req('/api/admin/products/'+productId+'/active',{method:'PATCH',token:a,body:{active:true}})).status,200);assert.equal((await req('/api/store')).data.products.length,1);
 }catch(e){console.error(logs);throw e;}finally{child.kill();await once(child,'exit');await new Promise(r=>mock.close(r));await rm(dir,{recursive:true,force:true});}
});

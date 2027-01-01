import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

test('PagBank: checkout, assinatura, conferência de valor, isolamento, saldo e idempotência',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'pagbank-test-'));
 const token='token-sandbox-ficticio', keys=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const checkouts=new Map(), remoteOrders=new Map();
 const mock=createServer(async(req,res)=>{
  res.setHeader('Content-Type','application/json');
  if(req.headers.authorization!=='Bearer '+token){res.statusCode=401;return res.end('{}');}
  const url=new URL(req.url,'http://localhost');
  if(req.method==='GET'&&url.pathname==='/public-keys')return res.end(JSON.stringify({public_key:keys.publicKey.export({type:'spki',format:'der'}).toString('base64')}));
  if(req.method==='POST'&&url.pathname==='/checkouts'){
   let raw='';for await(const c of req)raw+=c;
   const p=JSON.parse(raw),id='CHEC_'+(checkouts.size+1);
   const d={...p,id,status:'ACTIVE',orders:[],links:[{rel:'PAY',method:'GET',href:'https://sandbox.pagamento.pagbank.com.br/pagamento?code='+id}]};
   checkouts.set(id,d);return res.end(JSON.stringify(d));
  }
  if(req.method==='GET'&&url.pathname.startsWith('/checkouts/'))return res.end(JSON.stringify(checkouts.get(url.pathname.split('/').pop())||{}));
  if(req.method==='GET'&&url.pathname.startsWith('/orders/'))return res.end(JSON.stringify(remoteOrders.get(url.pathname.split('/').pop())||{}));
  res.statusCode=404;res.end('{}');
 });
 mock.listen(0,'127.0.0.1');await once(mock,'listening');
 const base='http://127.0.0.1:17846';
 const child=spawn(process.execPath,['server.js'],{env:{...process.env,NODE_ENV:'test',ADMIN_EMAIL:'admin@example.test',ADMIN_PASSWORD:'SenhaTeste-Longa-1234',APP_SECRET:'teste-local-segredo-0123456789abcdef',PAGBANK_TOKEN:token,PAGBANK_ENV:'sandbox',PAGBANK_API:'http://127.0.0.1:'+mock.address().port,PAGBANK_METHODS:'PIX,CREDIT_CARD,BOLETO',MP_ACCESS_TOKEN:'token-mp-ficticio',BASE_URL:'',RENDER_EXTERNAL_URL:'https://loja.example.test',PORT:'17846',LOJA_TEST_DB:dir},stdio:['ignore','pipe','pipe']});
 let logs='';child.stdout.on('data',x=>logs+=x);child.stderr.on('data',x=>logs+=x);
 async function req(url,{method='GET',body,bearer,headers={},raw}={}){
  const r=await fetch(base+url,{method,headers:{'X-Loja-Request':'1',...(bearer?{Cookie:bearer}:{}),...(body||raw?{'Content-Type':'application/json'}:{}),...headers},body:raw??(body?JSON.stringify(body):undefined)});
  const data=await(r.headers.get('content-type')?.includes('application/json')?r.json():r.text());const cookie=r.headers.getSetCookie().at(-1);if(cookie&&typeof data==='object'&&r.ok)data.token=cookie.split(';')[0];return {status:r.status,data};
 }
 const pub=()=>req('/api/store');
 const admin=(url,body,bearer,method='POST')=>req(url,{method,body,bearer});
 const webhook=(event,legacy=false,invalid=false)=>{
  const raw=JSON.stringify(event),sig=legacy?crypto.createHash('sha256').update(token+'-'+raw).digest('hex'):crypto.sign('sha256',Buffer.from(raw),keys.privateKey).toString('base64');
  return req('/api/pagbank/webhook',{method:'POST',raw,headers:{[legacy?'x-authenticity-token':'x-payload-signature']:invalid?'invalid':sig}});
 };
 function remote(checkout,{amount,status='PAID',id='ORDE_1',chargeId='CHAR_1',type='CREDIT_CARD',reference=checkout.reference_id}={}){
  const value=amount??checkout.items[0].unit_amount;
  const x={id,reference_id:reference,items:checkout.items,charges:[{id:chargeId,status,payment_method:{type},amount:{value,currency:'BRL',summary:{total:value,paid:status==='PAID'?value:0,refunded:0}}}]};
  remoteOrders.set(id,x);return x;
 }
 try{
  for(let i=0;i<70;i++){try{if((await pub()).status===200)break;}catch{}await new Promise(r=>setTimeout(r,100));}
  const initial=await pub();assert.equal(initial.data.payments.pagbank,true);assert.equal(initial.data.payments.mercadopago,false);assert.equal(initial.data.payments.sandbox,true);assert.ok(!JSON.stringify(initial.data).includes(token));
  const a=(await admin('/api/admin/login',{email:'admin@example.test',password:'SenhaTeste-Longa-1234'})).data.token;
  const u=(await admin('/api/register',{email:'cliente@example.test',password:'Cliente123'})).data.token;
  assert.equal((await admin('/api/admin/payments',{pagbank:false,mercadopago:false},u,'PUT')).status,401);
  assert.equal((await admin('/api/admin/products',{name:'Produto',category:'Digital',price:5,type:'link',content:'https://example.test/arquivo'},a)).status,200);
  const p=(await pub()).data.products[0];
  assert.equal((await admin('/api/admin/products',{name:'Link incorreto',category:'Digital',price:5,type:'link',content:'https://loja.example.test/'},a)).status,400);
  const first={productId:p.id,method:'pagbank',requestId:crypto.randomUUID()};
  let order=await admin('/api/orders',first,u);
  const duplicate=await admin('/api/orders',first,u);assert.equal(duplicate.status,200);assert.equal(duplicate.data.orderId,order.data.orderId);assert.equal(checkouts.size,1);
  assert.equal(order.status,200);assert.match(order.data.checkoutUrl,/pagbank\.com\.br/);
  const c=checkouts.get('CHEC_1');assert.equal(c.items[0].unit_amount,500);assert.deepEqual(c.payment_methods.map(m=>m.type),['PIX','CREDIT_CARD','BOLETO']);assert.deepEqual(c.payment_notification_urls,['https://loja.example.test/api/pagbank/webhook']);
  let x=remote(c,{status:'WAITING'});
  assert.equal((await webhook(x)).status,200);
  let m=(await req('/api/me',{bearer:u})).data;assert.equal(m.orders[0].status,'pending');assert.ok(!m.orders[0].link);
  x=remote(c,{amount:100});
  assert.equal((await webhook(x)).status,200);
  m=(await req('/api/me',{bearer:u})).data;assert.equal(m.orders[0].status,'pending');
  x=remote(c,{});
  assert.equal((await webhook(x,false,true)).status,401);
  m=(await req('/api/me',{bearer:u})).data;assert.equal(m.orders[0].status,'pending');
  assert.equal((await webhook(x)).status,200);
  m=(await req('/api/me',{bearer:u})).data;assert.equal(m.orders[0].status,'paid');assert.equal(m.orders[0].link,'https://example.test/arquivo');
  assert.equal((await webhook(x)).status,200);

  order=await admin('/api/orders',{method:'pagbank',recharge:10},u);
  assert.equal(order.status,200);
  const c2=checkouts.get('CHEC_2');assert.deepEqual(c2.payment_methods.map(m=>m.type),['PIX']);
  // A cobrança já utilizada não pode liberar outro pedido, mesmo se o valor for alterado.
  x=remote(c2,{id:'ORDE_2',chargeId:'CHAR_1',type:'PIX'});
  assert.equal((await webhook(x,true)).status,200);
  m=(await req('/api/me',{bearer:u})).data;assert.equal(m.balance,0);
  x=remote(c2,{id:'ORDE_2',chargeId:'CHAR_2',type:'PIX'});
  const repeated=await Promise.all([webhook(x,true),webhook(x,true),webhook(x,true)]);assert.ok(repeated.every(r=>r.status===200));
  m=(await req('/api/me',{bearer:u})).data;assert.equal(m.balance,1000);
  // Reconsulta do checkout recupera a confirmação quando não chega webhook.
  order=await admin('/api/orders',{productId:p.id,method:'pagbank'},u);
  const c3=checkouts.get('CHEC_3');x=remote(c3,{id:'ORDE_3',chargeId:'CHAR_3'});c3.orders=[{id:x.id}];
  m=(await req('/api/me',{bearer:u})).data;assert.equal(m.orders[0].status,'paid');
  assert.equal((await admin('/api/admin/payments',{pagbank:false,mercadopago:false},a,'PUT')).status,200);
  assert.equal((await pub()).data.payments.pagbank,false);
  assert.equal((await admin('/api/orders',{productId:p.id,method:'pagbank'},u)).status,503);
 }catch(e){console.error(logs);throw e;}finally{child.kill();await once(child,'exit');await new Promise(r=>mock.close(r));await rm(dir,{recursive:true,force:true});}
});

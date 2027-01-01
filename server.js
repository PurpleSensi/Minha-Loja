import express from 'express';
import { openDatabase } from './db.js';
import { uploadLimit, saveFile, storedFile, downloadFile } from './storage.js';
import crypto from 'node:crypto';
import {authSystem,hmac,same,hashPass} from './auth.js';
import path from 'node:path';
import * as pb from './pagbank.js';

const E = process.env;
for (const k of ['ADMIN_EMAIL','ADMIN_PASSWORD','APP_SECRET']) if (!E[k]) throw new Error(`Falta ${k} no .env`);
if (E.APP_SECRET.length < 32 || E.APP_SECRET.startsWith('troque') || E.ADMIN_PASSWORD.length < 12 || E.ADMIN_PASSWORD.startsWith('troque')) throw new Error('Configure ADMIN_PASSWORD com 12+ caracteres e APP_SECRET aleatório com 32+ caracteres');
const MP = E.NODE_ENV==='test' && E.MP_API ? E.MP_API : 'https://api.mercadopago.com';
const liveEnabled = E.PAYMENTS_LIVE_ENABLED === 'true';
const mpConfigured = !!E.MP_ACCESS_TOKEN && !pb.sandbox && liveEnabled;
const db = await openDatabase(pb.sandbox);
const {one,all,run}=db;
async function setting(k){return (await one('SELECT v FROM settings WHERE k=?',k))?.v;}
const paymentState=async()=>({
  mercadopago:mpConfigured&&await setting('pay_mp')!=='off',
  pagbank:pb.configured&&(pb.sandbox||liveEnabled)&&await setting('pay_pb')!=='off',
  pagbankEnvironment:pb.configured?pb.environment:null,
  pagbankMethods:pb.configured?pb.accepted:[],
  sandbox:pb.sandbox
});

const {auth,issue,revoke,limit}=authSystem(db,pb.sandbox);
const fail = (status, msg) => { throw Object.assign(new Error(msg), { status }); };

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((req,res,next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
  });
  if (req.path.startsWith('/api/')) res.set('Cache-Control','no-store');
  next();
});
app.post('/api/pagbank/webhook', express.raw({type:()=>true,limit:'100kb'}), pagbankWebhook);
// APIs privadas usam cookies HttpOnly. Uma requisição não segura precisa de um cabeçalho
// de mesma origem; o navegador não pode enviar este cabeçalho fora da origem sem CORS.
app.use('/api',(req,res,next)=>{
  if(['GET','HEAD','OPTIONS'].includes(req.method)||req.path==='/webhook')return next();
  if(req.get('X-Loja-Request')!=='1'||req.get('Sec-Fetch-Site')==='cross-site')return res.status(403).json({error:'Origem da operação não autorizada'});
  const origin=req.get('Origin');
  const expected=[pb.baseUrl,E.RENDER_EXTERNAL_URL,req.protocol+'://'+req.get('host')].filter(Boolean);
  if(origin&&!expected.includes(origin))return res.status(403).json({error:'Origem da operação não autorizada'});
  next();
});
app.use(express.json({limit:'100kb'}));
app.get(['/gestao','/gestao/'], (req,res) => {
  res.set({'X-Robots-Tag':'noindex, nofollow','Cache-Control':'no-store'});
  res.sendFile(path.resolve('private/admin.html'));
});
app.get('/gestao.js', (req,res) => {res.set('Cache-Control','no-cache');res.sendFile(path.resolve('private/admin.js'));});
app.get('/gestao.css', (req,res) => {res.set('Cache-Control','no-cache');res.sendFile(path.resolve('private/admin.css'));});
app.use(express.static('public',{setHeaders(res,file){if(/\.(?:html|js|css)$/.test(file))res.set('Cache-Control','no-cache');}}));

app.post('/api/register', limit('register',15), async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase(), pass = String(req.body?.password || '');
  if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 254 || pass.length < 8 || pass.length > 256) fail(400, 'Informe um e-mail válido e uma senha de 8 a 256 caracteres');
  if (email === E.ADMIN_EMAIL.trim().toLowerCase()) fail(400, 'E-mail indisponível');
  if (await one('SELECT 1 FROM users WHERE email=?', email)) fail(400, 'E-mail já cadastrado');
  const r = await run('INSERT INTO users(email,pass) VALUES(?,?) ON CONFLICT(email) DO NOTHING RETURNING id', email, await hashPass(pass));
  if(!r.lastInsertRowid) fail(400,'E-mail já cadastrado');
  await issue(req,res,{id:Number(r.lastInsertRowid),remember:req.body?.remember!==false});
  res.json({ok:true});
});
app.post('/api/login', limit('login',30), async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase(), pass = String(req.body?.password || '');
  if (email === E.ADMIN_EMAIL.trim().toLowerCase() || email.length > 254 || pass.length > 256) fail(401, 'E-mail ou senha incorretos');
  const u = await one('SELECT * FROM users WHERE email=?', email);
  const hash=await hashPass(pass,u?.pass?.split(':')[0]||'1d5d80413342f8f63914df2573970638');
  if (!u || !same(hash,u.pass)) fail(401, 'E-mail ou senha incorretos');
  await issue(req,res,{id:u.id,remember:req.body?.remember!==false});
  res.json({ok:true});
});

app.post('/api/admin/login',limit('admin',12),async(req,res)=>{
  const email=String(req.body?.email||'').trim().toLowerCase(),pass=String(req.body?.password||'');
  if(email!==E.ADMIN_EMAIL.trim().toLowerCase()||pass.length>256||!same(hmac(pass),hmac(E.ADMIN_PASSWORD)))fail(401,'Credenciais inválidas');
  await issue(req,res,{admin:true,remember:req.body?.remember===true});res.json({ok:true});
});
app.post('/api/logout',async(req,res)=>{await revoke(req,res,false);res.json({ok:true});});
app.post('/api/admin/logout',async(req,res)=>{await revoke(req,res,true);res.json({ok:true});});
app.put('/api/account/password',auth(false),limit('pass',12),async(req,res)=>{
  const old=String(req.body?.current||''),password=String(req.body?.password||'');
  if(old.length>256||password.length<10||password.length>256||old===password)fail(400,'Use uma nova senha de 10 a 256 caracteres.');
  const u=await one('SELECT pass FROM users WHERE id=?',req.user.id);
  if(!u||!same(await hashPass(old,u.pass.split(':')[0]),u.pass))fail(401,'Senha atual incorreta.');
  const hashed=await hashPass(password);
  await db.transaction(async tx=>{
    if(!(await tx.run('UPDATE users SET pass=? WHERE id=? AND pass=?',hashed,req.user.id,u.pass)).changes)fail(409,'A senha já foi alterada.');
    await tx.run('DELETE FROM sessions WHERE user_id=?',req.user.id);
  });
  await issue(req,res,{id:req.user.id,remember:req.user.remember});res.json({ok:true});
});

// O banco já foi inicializado antes de o servidor começar a escutar.
app.get('/health',(req,res)=>res.json({ok:true}));
app.get('/api/store', async (req, res) => res.json({
  settings: Object.fromEntries((await all("SELECT k,v FROM settings WHERE k IN ('name','contact','color','terms','privacy','description')")).map(r => [r.k, r.v])),
  payments: await paymentState(),
  products: await all('SELECT id,name,category,price,description FROM products WHERE active=1 ORDER BY category,name,id LIMIT 3000')
}));

async function mp(url, body, key) {
  if (!mpConfigured) fail(503, 'Mercado Pago ainda não configurado');
  const r = await fetch(MP + url, { method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(15000),
    redirect:'error', headers: { Authorization: `Bearer ${E.MP_ACCESS_TOKEN}`, 'Content-Type': 'application/json', ...(key && { 'X-Idempotency-Key': key }) },
    body: body && JSON.stringify(body) });
  if (!r.ok) { console.error('Mercado Pago', r.status); fail(502, 'Falha no Mercado Pago, tente de novo'); }
  return r.json();
}
// libera o pedido uma única vez, só se o Mercado Pago confirmar valor e referência
async function sync(mpId) {
  const p = await mp('/v1/payments/' + encodeURIComponent(mpId));
  const o = await one('SELECT * FROM orders WHERE mp_id=?', String(p.id));
  if (!o || p.external_reference !== o.mp_ref) return;
  if (p.status === 'approved' && p.currency_id==='BRL' && Math.round(p.transaction_amount * 100) === o.amount) {
    await db.transaction(async tx=>{
      if ((await tx.run("UPDATE orders SET status='paid' WHERE id=? AND status='pending'",o.id)).changes && !o.product_id)
        await tx.run('UPDATE users SET balance=balance+? WHERE id=?',o.amount,o.user_id);
    });
  } else if (['cancelled','rejected'].includes(p.status)) await run("UPDATE orders SET status='cancelled' WHERE id=? AND status='pending'",o.id);
}

app.post('/api/orders',auth(false),limit('order',60),async (req, res) => {
  const {productId,method,recharge}=req.body||{};
  const key=String(req.body?.requestId||crypto.randomUUID());
  if(!/^[a-z0-9-]{16,80}$/i.test(key))fail(400,'Identificador de pedido inválido.');
  if(productId!==undefined&&(!Number.isSafeInteger(Number(productId))||Number(productId)<1||Number(productId)>2147483647))fail(400,'Produto inválido.');
  if(productId!==undefined&&recharge!==undefined)fail(400,'Escolha produto ou recarga.');
  const user = await one('SELECT * FROM users WHERE id=?', req.user.id);
  if (!user) fail(401, 'Conta não encontrada');
  const p = productId ? await one('SELECT * FROM products WHERE id=? AND active=1', Number(productId)) : null;
  if (productId && !p) fail(404, 'Produto indisponível');
  if(p?.type==='link'&&ownLink(p.content))fail(409,'Este produto precisa de um link de entrega válido. Contate a loja.');
  const amount = p ? p.price : Math.round(Number(recharge) * 100);
  if (!Number.isInteger(amount) || amount < 100 || amount > 1000000) fail(400, 'Valor deve ficar entre R$ 1 e R$ 10.000');
  if (!['pix','pagbank','saldo'].includes(method) || (method === 'saldo' && !p)) fail(400, 'Forma de pagamento inválida');
  if (method==='pix'&&!(await paymentState()).mercadopago) fail(503,'Mercado Pago não está disponível.');
  if (method==='pagbank'&&(!(await paymentState()).pagbank||(!p&&!pb.accepted.includes('PIX')))) fail(503,'PagBank não está disponível para esta operação.');
  const existing=async(executor=db)=>executor.one('SELECT id,method,product_id,amount,status,pb_url,pb_checkout,mp_id FROM orders WHERE user_id=? AND request_key=?',user.id,key);
  function prior(o){
    if(!o||o.method!==method||o.amount!==amount||(o.product_id??null)!==(p?.id??null))fail(409,'Pedido já utilizado com outros dados.');
    if(o.status==='cancelled')fail(409,'Pedido cancelado. Inicie outro pedido.');
    if(o.status==='pending'&&o.method==='pagbank'&&!o.pb_checkout)fail(409,'Pedido ainda está sendo criado. Confira Meus pedidos e aguarde.');
    if(o.status==='pending'&&o.method==='pix'&&!o.mp_id)fail(409,'Pedido ainda está sendo criado. Confira Meus pedidos e aguarde.');
    return {ok:true,orderId:o.id,...(o.status==='pending'&&pb.isPaymentUrl(o.pb_url)?{checkoutUrl:o.pb_url}:{})};
  }
  const prev=await existing();if(prev)return res.json(prior(prev));
  const insert=async(status,executor=db)=>(await executor.run('INSERT INTO orders(user_id,product_id,title,amount,method,status,type,content,request_key) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,request_key) DO NOTHING RETURNING id',
     user.id,p?.id??null,p?.name??'Recarga de saldo',amount,method,status,p?.type??null,p?.content??null,key)).lastInsertRowid;
  if(method==='saldo'){
    const result=await db.transaction(async tx=>{
      const id=await insert('paid',tx);if(!id)return prior(await existing(tx));
      if(!(await tx.run('UPDATE users SET balance=balance-? WHERE id=? AND balance>=?',amount,user.id,amount)).changes)fail(400,'Saldo insuficiente');
      return {ok:true,orderId:id};
    });
    return res.json(result);
  }
  const id=await insert('pending');if(!id)return res.json(prior(await existing()));
  if(method==='pagbank'){
    const reference='loja-'+crypto.randomUUID();
    await run('UPDATE orders SET pb_ref=?,pb_environment=? WHERE id=?',reference,pb.environment,id);
    try{
      const checkout=await pb.createCheckout({reference,title:p?.name??'Recarga de saldo',amount,recharge:!p});
      await run('UPDATE orders SET pb_checkout=?,pb_url=? WHERE id=?',checkout.id,checkout.url,id);
      return res.json({ok:true,checkoutUrl:checkout.url,orderId:id});
    }catch(e){await run("UPDATE orders SET status='cancelled' WHERE id=? AND pb_checkout IS NULL",id);throw e;}
  }
  const reference='pedido-'+id+'-'+crypto.randomUUID();
  await run('UPDATE orders SET mp_ref=? WHERE id=?',reference,id);
  let pay;
  try { pay = await mp('/v1/payments', { transaction_amount: amount / 100, description: p?.name ?? 'Recarga de saldo', payment_method_id: 'pix',
    payer: { email: user.email }, external_reference: reference,
    ...(pb.baseUrl && { notification_url: pb.baseUrl + '/api/webhook' }) }, crypto.randomUUID()); }
  catch (e) { await run("UPDATE orders SET status='cancelled' WHERE id=?", id); throw e; }
  const t=pay?.point_of_interaction?.transaction_data;
  if(!pay?.id||!t?.qr_code)fail(502,'Resposta PIX inválida. Consulte Meus pedidos antes de tentar novamente.');
  await run('UPDATE orders SET mp_id=?,qr=?,qr_img=? WHERE id=?', String(pay.id), t.qr_code, t.qr_code_base64, id);
  res.json({ok:true,orderId:id});
});

app.post('/api/webhook', async (req, res) => {
  const dataId = String(req.query['data.id'] || '');
  const sig = Object.fromEntries(String(req.headers['x-signature'] || '').split(',').map(x => x.trim().split('=')));
  const manifest = `id:${dataId.toLowerCase()};request-id:${req.headers['x-request-id']};ts:${sig.ts};`;
  const expected = crypto.createHmac('sha256', E.MP_WEBHOOK_SECRET || '').update(manifest).digest('hex');
  if (!E.MP_WEBHOOK_SECRET || !same(String(sig.v1 || ''), expected)) return res.sendStatus(401);
  if (await one('SELECT 1 FROM orders WHERE mp_id=?', dataId)) await sync(dataId);
  res.sendStatus(200);
});

// Apenas uma cobrança confirmada pelo PagBank, vinculada ao pedido certo, pode liberar o produto.
async function settlePB(o,charge){
  if(!pb.isPaidCharge(charge,o.amount)||o.pb_environment!==pb.environment)return false;
  try{
    return await db.transaction(async tx=>{
      const used=await tx.one('SELECT id FROM orders WHERE pb_charge=?',charge.id);
      if(used&&used.id!==o.id)return false;
      const changed=(await tx.run("UPDATE orders SET status='paid',pb_charge=? WHERE id=? AND method='pagbank' AND status='pending'",charge.id,o.id)).changes;
      if(changed&&!o.product_id)await tx.run('UPDATE users SET balance=balance+? WHERE id=?',o.amount,o.user_id);
      return !!changed;
    });
  }catch(e){if(e.code==='23505')return false;throw e;}
}
function checkoutOrder(ref) {return one("SELECT * FROM orders WHERE method='pagbank' AND pb_ref=? AND pb_environment=?",ref,pb.environment);}
async function syncPBOrder(o,id){
  if(!pb.orderIdValid(id)||o.status!=='pending'||!o.pb_checkout)return false;
  const remote=await pb.getOrder(id);
  const itemMatch=Array.isArray(remote.items)&&remote.items.length===1&&remote.items[0].reference_id===o.pb_ref&&remote.items[0].quantity===1&&remote.items[0].unit_amount===o.amount;
  if(remote.id!==id||(remote.reference_id!==o.pb_ref&&!itemMatch))return false;
  await run('UPDATE orders SET pb_order=? WHERE id=? AND status=?',id,o.id,'pending');
  for(const charge of (Array.isArray(remote.charges)?remote.charges:[]))if(await settlePB(o,charge))return true;
  return false;
}
async function syncPBCheckout(o){
  if(o.status!=='pending'||!pb.configured||!pb.checkoutIdValid(o.pb_checkout)||o.pb_environment!==pb.environment)return;
  if(o.pb_order&&await syncPBOrder(o,o.pb_order))return;
  const checkout=await pb.getCheckout(o.pb_checkout);
  if(checkout.id!==o.pb_checkout||checkout.reference_id!==o.pb_ref)return;
  // A consulta do checkout pode incluir pedidos/pagamentos associados; a ordem é reconsultada.
  for(const group of [checkout.orders,checkout.payments,checkout.charges,checkout.data,checkout.results]) {
    if(!Array.isArray(group))continue;
    for(const item of group.slice(0,100)){
      const id=typeof item==='string'?item:item?.id;
      if(pb.orderIdValid(id)&&id!==o.pb_order&&await syncPBOrder(o,id))return;
      if(pb.chargeIdValid(id)){
        const charge=await pb.getCharge(id);
        if(charge.id===id&&await settlePB(o,charge))return;
      }
    }
  }
  // Checkout expirado não implica boleto cancelado. Não cancela um pagamento aguardando liquidação.
}
async function pagbankWebhook(req,res){
  if(!await pb.verifyWebhook(req.body,req.headers))return res.sendStatus(401);
  let event;
  try{event=JSON.parse(req.body.toString('utf8'));}catch{return res.sendStatus(400);}
  if(!event)return res.sendStatus(200);
  const refs=[event.reference_id,...(Array.isArray(event.items)?event.items.map(i=>i?.reference_id):[])].filter(x=>typeof x==='string');
  let o; for(const ref of refs){o=await checkoutOrder(ref);if(o)break;}
  if(!o||o.status!=='pending')return res.sendStatus(200);
  if(!o.pb_checkout)return res.sendStatus(503); // webhook anterior ao armazenamento da resposta
  if(pb.orderIdValid(event.id))await syncPBOrder(o,event.id);
  else if(event.id===o.pb_checkout)await syncPBCheckout(o);
  res.sendStatus(200);
}
const checked=new Map();
async function checkOrder(o){
  if(o.status!=='pending')return;
  if(o.method==='pagbank'&&pb.configured&&o.pb_checkout)return syncPBCheckout(o);
  if(o.method==='pix'&&mpConfigured&&o.mp_id)return sync(o.mp_id);
}
function pageNumber(v){const p=Number(v??1);return Number.isSafeInteger(p)&&p>0&&p<100000?p:1;}
function validId(v){const id=Number(v);if(!Number.isSafeInteger(id)||id<1||id>2147483647)fail(400,'Identificador inválido.');return id;}
app.get('/api/me',auth(false),async(req,res)=>{
  const u=await one('SELECT email,balance FROM users WHERE id=?',req.user.id);
  if(!u)fail(401,'Conta não encontrada');
  const now=Date.now();
  if(checked.size>5000)for(const [k,t] of checked)if(now-t>300000)checked.delete(k);
  if(checked.size>10000)checked.clear();
  const pending=await all("SELECT * FROM orders WHERE user_id=? AND status='pending' AND (mp_id IS NOT NULL OR pb_checkout IS NOT NULL) ORDER BY id DESC LIMIT 5",req.user.id);
  await Promise.all(pending.filter(o=>{if(now-(checked.get(o.id)||0)<30000)return false;checked.set(o.id,now);return true;}).map(o=>checkOrder(o).catch(e=>console.error('Consulta pagamento:',e.status||e.name))));
  const page=pageNumber(req.query.page),size=20,filter=['paid','pending','cancelled'].includes(req.query.status)?req.query.status:null;
  const where='user_id=?'+(filter?' AND status=?':''),args=filter?[req.user.id,filter]:[req.user.id];
  const total=Number((await one('SELECT COUNT(*) AS n FROM orders WHERE '+where,...args)).n);
  const orders=(await all('SELECT * FROM orders WHERE '+where+' ORDER BY id DESC LIMIT ? OFFSET ?',...args,size,(page-1)*size)).map(o=>({
    id:o.id,title:o.title,amount:o.amount,status:o.status,method:o.method,created:o.created,
    ...(o.status==='pending'&&{qr:o.qr,qr_img:o.qr_img,checkoutUrl:o.method==='pagbank'&&pb.isPaymentUrl(o.pb_url)?o.pb_url:undefined}),
    ...(o.status==='paid'&&o.type&&{type:o.type,link:o.type==='link'?o.content:undefined})
  }));
  const pendingCount=Number((await one("SELECT COUNT(*) AS n FROM orders WHERE user_id=? AND status='pending'",req.user.id)).n);
  const updated=await one('SELECT email,balance FROM users WHERE id=?',req.user.id);
  res.json({...updated,orders,page,pages:Math.max(1,Math.ceil(total/size)),pendingCount});
});
app.get('/api/download/:id', auth(false), async (req, res) => {
  const o = await one("SELECT content FROM orders WHERE id=? AND user_id=? AND status='paid' AND type='file'", validId(req.params.id), req.user.id);
  if (!o) fail(404, 'Arquivo não disponível');
  const f = JSON.parse(o.content);
  await downloadFile(db,f,res);
});

async function adminOrders(req){
  const page=pageNumber(req.query.page),size=25;
  const status=['paid','pending','cancelled'].includes(req.query.status)?req.query.status:null;
  const q=String(req.query.q||'').trim().slice(0,100).toLowerCase();
  const clauses=[],args=[];
  if(status){clauses.push('o.status=?');args.push(status);}
  if(q){clauses.push("(LOWER(u.email) LIKE ? OR LOWER(o.title) LIKE ? OR CAST(o.id AS TEXT)=?)");args.push('%'+q+'%','%'+q+'%',q.replace(/^#/,''));}
  const join=' FROM orders o JOIN users u ON u.id=o.user_id'+(clauses.length?' WHERE '+clauses.join(' AND '):'');
  const total=Number((await one('SELECT COUNT(*) AS n'+join,...args)).n);
  return {orders:await all('SELECT o.id,o.title,o.amount,o.method,o.status,o.created,u.email'+join+' ORDER BY o.id DESC LIMIT ? OFFSET ?',...args,size,(page-1)*size),page,pages:Math.max(1,Math.ceil(total/size)),total};
}
app.get('/api/admin',auth(true),async(req,res)=>{
  const stats=await one("SELECT COUNT(*) AS orders,COUNT(*) FILTER (WHERE status='paid') AS paid,COUNT(*) FILTER (WHERE status='pending') AS pending,COALESCE(SUM(amount) FILTER (WHERE status='paid' AND product_id IS NOT NULL),0) AS sales,COALESCE(SUM(amount) FILTER (WHERE status='paid' AND method IN ('pix','pagbank')),0) AS received FROM orders");
  const customerCount=Number((await one('SELECT COUNT(*) AS n FROM users')).n);
  res.json({
    fileLimitMB:uploadLimit==='50mb'?50:5,
    paymentConfig:{mpConfigured,pagbankConfigured:pb.configured,pagbankReady:pb.configured&&(pb.sandbox||liveEnabled),liveEnabled,pagbankEnvironment:pb.environment,methods:pb.accepted,...await paymentState()},
    stats:{...Object.fromEntries(Object.entries(stats).map(([k,v])=>[k,Number(v)])),customers:customerCount},
    products:await all('SELECT id,name,category,price,type,description,active,content FROM products ORDER BY active DESC,id DESC LIMIT 3000'),
    ...await adminOrders(req)
  });
});
app.get('/api/admin/orders',auth(true),async(req,res)=>res.json(await adminOrders(req)));
app.post('/api/admin/orders/:id/check',auth(true),limit('reconcile',35),async(req,res)=>{
  const o=await one('SELECT * FROM orders WHERE id=?',validId(req.params.id));
  if(!o)fail(404,'Pedido não encontrado.');
  await checkOrder(o);
  res.json({status:(await one('SELECT status FROM orders WHERE id=?',o.id)).status});
});
app.put('/api/admin/settings', auth(true), async (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0,100), contact = String(req.body?.contact || '').trim(), color = String(req.body?.color || ''), terms=String(req.body?.terms||'').trim(),privacy=String(req.body?.privacy||'').trim(),description=String(req.body?.description||'').trim().slice(0,300);
  if ([contact,terms,privacy].some(v=>v&&(!isHttps(v)||v.length>500)) || !/^#[0-9a-f]{6}$/i.test(color)) fail(400,'Confira o link HTTPS e a cor');
  for (const [k,v] of Object.entries({name,contact,color,terms,privacy,description}))
    await run('INSERT INTO settings VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, v);
  res.json({ ok: true });
});
app.put('/api/admin/payments',auth(true),async(req,res)=>{
 if(typeof req.body?.mercadopago!=='boolean'||typeof req.body?.pagbank!=='boolean')fail(400,'Configuração inválida');
 for(const [k,v] of [['pay_mp',req.body.mercadopago],['pay_pb',req.body.pagbank]]){
  await run('INSERT INTO settings VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v',k,v?'on':'off');
 }
 res.json({ok:true,payments:await paymentState()});
});
app.post('/api/admin/upload', auth(true), express.raw({type:()=>true,limit:uploadLimit}), async(req,res)=>{
  if(!Buffer.isBuffer(req.body)||!req.body.length)fail(400,'Arquivo vazio');
  const name=path.basename(String(req.query.name||'arquivo').replace(/\\/g,'/')).replace(/[\x00-\x1f\x7f]/g,'').slice(0,200)||'arquivo';
  const f=await saveFile(db,name,req.body);
  res.json({content:JSON.stringify(f)});
});
function isHttps(value) {
  try { const u = new URL(value); return u.protocol === 'https:' && !!u.hostname && !u.username && !u.password; } catch { return false; }
}
async function validFile(value){try{return !!await storedFile(db,JSON.parse(value));}catch{return false;}}
function ownLink(value){
  try {
    const a=new URL(value);
    return [pb.baseUrl,E.RENDER_EXTERNAL_URL].filter(Boolean).some(v=>new URL(v).origin===a.origin);
  }catch{return false;}
}
async function validateProduct(body){
  body=body||{};
  const name=String(body.name||'').trim(),category=String(body.category||'Geral').trim()||'Geral',description=String(body.description||'').trim(),type=body.type,content=String(body.content||'').trim(),cents=Math.round(Number(body.price)*100);
  if(!name||name.length>150||category.length>100||description.length>1500||!Number.isInteger(cents)||cents<100||cents>1000000||!['link','file'].includes(type)||content.length>3000||(type==='link'?!isHttps(content):!await validFile(content)))fail(400,'Confira nome, preço (R$ 1 a R$ 10.000) e a entrega (link HTTPS ou arquivo enviado).');
  if(type==='link'&&ownLink(content))fail(400,'O link de entrega não pode apontar para a própria loja. Use o link real do produto ou envie um arquivo.');
  return [name,category,cents,type,content,description];
}
app.post('/api/admin/products',auth(true),async(req,res)=>{
  const v=await validateProduct(req.body);
  const r=await run('INSERT INTO products(name,category,price,type,content,description) VALUES(?,?,?,?,?,?) RETURNING id',...v);
  res.json({ok:true,id:r.lastInsertRowid});
});
app.put('/api/admin/products/:id',auth(true),async(req,res)=>{
  const v=await validateProduct(req.body);
  if(!(await run('UPDATE products SET name=?,category=?,price=?,type=?,content=?,description=? WHERE id=?',...v,validId(req.params.id))).changes)fail(404,'Produto não encontrado.');
  res.json({ok:true});
});
app.patch('/api/admin/products/:id/active',auth(true),async(req,res)=>{
  if(typeof req.body?.active!=='boolean')fail(400,'Estado inválido.');
  const id=validId(req.params.id);
  const p=await one('SELECT * FROM products WHERE id=?',id);
  if(!p)fail(404,'Produto não encontrado.');
  if(req.body.active&&p.type==='link'&&ownLink(p.content))fail(400,'Corrija primeiro o link de entrega.');
  await run('UPDATE products SET active=? WHERE id=?',req.body.active?1:0,id);res.json({ok:true});
});
app.delete('/api/admin/products/:id',auth(true),async(req,res)=>{await run('UPDATE products SET active=0 WHERE id=?',validId(req.params.id));res.json({ok:true});});
app.use('/api',(req,res)=>res.status(404).json({error:'Rota não encontrada.'}));

app.use((err, req, res, next) => {
  if (!err.status) console.error("Erro interno:",err.code||err.name);
  if(res.headersSent)return next(err);
  const status=Number.isInteger(err.status)&&err.status>=400&&err.status<600?err.status:500;
  const message=status===413?'Arquivo ou solicitação acima do limite.':status===400&&err.type==='entity.parse.failed'?'Dados inválidos.':status<500||err.status===502||err.status===503?err.message:'Erro no servidor';
  res.status(status).json({error:message});
});
const server=app.listen(E.PORT || 3000, '0.0.0.0', () => console.log('Loja no ar na porta ' + (E.PORT || 3000)));
for(const sig of ['SIGTERM','SIGINT'])process.once(sig,()=>{server.close(async()=>{await db.close();process.exit(0);});});

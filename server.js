import express from 'express';
import { openDatabase } from './db.js';
import { uploadLimit, saveFile, storedFile, downloadFile } from './storage.js';
import crypto from 'node:crypto';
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

const hmac = s => crypto.createHmac('sha256', E.APP_SECRET).update(s).digest('base64url');
const same = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const hashPass = (p, salt = crypto.randomBytes(16).toString('hex')) => salt + ':' + crypto.scryptSync(p, salt, 32).toString('hex');
// Separate admin signatures; rotating ADMIN_PASSWORD revokes old admin sessions.
const tokenMac = (b, admin) => hmac((pb.sandbox?'pagbank-sandbox:':'')+(admin ? 'admin:' + hmac(E.ADMIN_PASSWORD) + ':' : 'customer:') + b);
const sign = o => { const b = Buffer.from(JSON.stringify({ ...o, exp: Date.now() + (o.admin ? 2 : 24) * 3600000 })).toString('base64url'); return b + '.' + tokenMac(b, !!o.admin); };
function auth(admin) {
  return (req, res, next) => {
    const m = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(req.headers.authorization || '');
    if (!m || !same(m[2], tokenMac(m[1], admin))) return res.status(401).json({ error: 'Entre na sua conta' });
    try { req.user = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')); } catch { return res.status(401).json({ error: 'Sessão inválida' }); }
    if (!req.user || !Number.isFinite(req.user.exp) || req.user.exp <= Date.now() || !!req.user.admin !== admin || (!admin && !Number.isInteger(req.user.id)))
      return res.status(401).json({ error: 'Sessão inválida, entre novamente' });
    next();
  };
}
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
app.use(express.json({limit:'100kb'}));
app.get(['/gestao','/gestao/'], (req,res) => {
  res.set({'X-Robots-Tag':'noindex, nofollow','Cache-Control':'no-store'});
  res.sendFile(path.resolve('private/admin.html'));
});
app.get('/gestao.js', (req,res) => res.sendFile(path.resolve('private/admin.js')));
app.get('/gestao.css', (req,res) => res.sendFile(path.resolve('private/admin.css')));
app.use(express.static('public'));

const tries = new Map();
setInterval(() => tries.clear(), 15 * 60e3).unref();
function limit(req, res, next) {
  const n = (tries.get(req.ip) || 0) + 1; tries.set(req.ip, n);
  n > 30 ? res.status(429).json({ error: 'Muitas tentativas, aguarde' }) : next();
}
app.post('/api/register', limit, async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase(), pass = String(req.body?.password || '');
  if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 254 || pass.length < 8 || pass.length > 256) fail(400, 'Informe um e-mail válido e uma senha de 8 a 256 caracteres');
  if (email === E.ADMIN_EMAIL.trim().toLowerCase()) fail(400, 'E-mail indisponível');
  if (await one('SELECT 1 FROM users WHERE email=?', email)) fail(400, 'E-mail já cadastrado');
  const r = await run('INSERT INTO users(email,pass) VALUES(?,?) ON CONFLICT(email) DO NOTHING RETURNING id', email, hashPass(pass));
  if(!r.lastInsertRowid) fail(400,'E-mail já cadastrado');
  res.json({ token: sign({ id: Number(r.lastInsertRowid) }) });
});
app.post('/api/login', limit, async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase(), pass = String(req.body?.password || '');
  if (email === E.ADMIN_EMAIL.trim().toLowerCase() || email.length > 254 || pass.length > 256) fail(401, 'E-mail ou senha incorretos');
  const u = await one('SELECT * FROM users WHERE email=?', email);
  if (!u || !same(hashPass(pass, u.pass.split(':')[0]), u.pass)) fail(401, 'E-mail ou senha incorretos');
  res.json({ token: sign({ id: u.id }) });
});

const adminTries = new Map();
setInterval(() => adminTries.clear(), 15 * 60e3).unref();
app.post('/api/admin/login', (req,res) => {
  const count = (adminTries.get(req.ip) || 0) + 1;
  adminTries.set(req.ip,count);
  if (count > 10) fail(429,'Muitas tentativas. Aguarde 15 minutos.');
  const email = String(req.body?.email || '').trim().toLowerCase(), pass = String(req.body?.password || '');
  if (email !== E.ADMIN_EMAIL.trim().toLowerCase() || pass.length > 256 || !same(hmac(pass), hmac(E.ADMIN_PASSWORD))) fail(401,'Credenciais inválidas');
  adminTries.delete(req.ip);
  res.json({token: sign({admin:true})});
});

// O banco já foi inicializado antes de o servidor começar a escutar.
app.get('/health',(req,res)=>res.json({ok:true}));
app.get('/api/store', async (req, res) => res.json({
  settings: Object.fromEntries((await all('SELECT k,v FROM settings')).map(r => [r.k, r.v])),
  payments: await paymentState(),
  products: await all('SELECT id,name,category,price FROM products WHERE active=1 ORDER BY category,name')
}));

async function mp(url, body, key) {
  if (!mpConfigured) fail(503, 'Mercado Pago ainda não configurado');
  const r = await fetch(MP + url, { method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${E.MP_ACCESS_TOKEN}`, 'Content-Type': 'application/json', ...(key && { 'X-Idempotency-Key': key }) },
    body: body && JSON.stringify(body) });
  if (!r.ok) { console.error('Mercado Pago', r.status); fail(502, 'Falha no Mercado Pago, tente de novo'); }
  return r.json();
}
// libera o pedido uma única vez, só se o Mercado Pago confirmar valor e referência
async function sync(mpId) {
  const p = await mp('/v1/payments/' + encodeURIComponent(mpId));
  const o = await one('SELECT * FROM orders WHERE mp_id=?', String(p.id));
  if (!o || p.external_reference !== o.mp_ref) return;
  if (p.status === 'approved' && Math.round(p.transaction_amount * 100) === o.amount) {
    await db.transaction(async tx=>{
      if ((await tx.run("UPDATE orders SET status='paid' WHERE id=? AND status='pending'",o.id)).changes && !o.product_id)
        await tx.run('UPDATE users SET balance=balance+? WHERE id=?',o.amount,o.user_id);
    });
  } else if (['cancelled','rejected'].includes(p.status)) await run("UPDATE orders SET status='cancelled' WHERE id=? AND status='pending'",o.id);
}

app.post('/api/orders', auth(false), async (req, res) => {
  const { productId, method, recharge } = req.body || {};
  const user = await one('SELECT * FROM users WHERE id=?', req.user.id);
  if (!user) fail(401, 'Conta não encontrada');
  const p = productId ? await one('SELECT * FROM products WHERE id=? AND active=1', Number(productId)) : null;
  if (productId && !p) fail(404, 'Produto indisponível');
  const amount = p ? p.price : Math.round(Number(recharge) * 100);
  if (!Number.isInteger(amount) || amount < 100 || amount > 1000000) fail(400, 'Valor deve ficar entre R$ 1 e R$ 10.000');
  if (!['pix','pagbank','saldo'].includes(method) || (method === 'saldo' && !p)) fail(400, 'Forma de pagamento inválida');
  if (method==='pix'&&!(await paymentState()).mercadopago) fail(503,'Mercado Pago não está disponível.');
  if (method==='pagbank'&&(!(await paymentState()).pagbank||(!p&&!pb.accepted.includes('PIX')))) fail(503,'PagBank não está disponível para esta operação.');
  const insert = async (status,executor=db) => (await executor.run('INSERT INTO orders(user_id,product_id,title,amount,method,status,type,content) VALUES(?,?,?,?,?,?,?,?) RETURNING id',
    user.id,p?.id??null,p?.name??'Recarga de saldo',amount,method,status,p?.type??null,p?.content??null)).lastInsertRowid;
  if (method === 'saldo') {
    await db.transaction(async tx=>{
      if (!(await tx.run('UPDATE users SET balance=balance-? WHERE id=? AND balance>=?',amount,user.id,amount)).changes) fail(400,'Saldo insuficiente');
      await insert('paid',tx);
    });
    return res.json({ok:true});
  }
  if (method==='pagbank'){
    const id=Number(await insert('pending')),reference='loja-'+crypto.randomUUID();
    await run('UPDATE orders SET pb_ref=?,pb_environment=? WHERE id=?',reference,pb.environment,id);
    try{
      const checkout=await pb.createCheckout({reference,title:p?.name??'Recarga de saldo',amount,recharge:!p});
      await run('UPDATE orders SET pb_checkout=?,pb_url=? WHERE id=?',checkout.id,checkout.url,id);
      return res.json({ok:true,checkoutUrl:checkout.url,orderId:id});
    }catch(e){await run("UPDATE orders SET status='cancelled' WHERE id=? AND pb_checkout IS NULL",id);throw e;}
  }
  const id = Number(await insert('pending'));
  const reference='pedido-'+id+'-'+crypto.randomUUID();
  await run('UPDATE orders SET mp_ref=? WHERE id=?',reference,id);
  let pay;
  try { pay = await mp('/v1/payments', { transaction_amount: amount / 100, description: p?.name ?? 'Recarga de saldo', payment_method_id: 'pix',
    payer: { email: user.email }, external_reference: reference,
    ...(pb.baseUrl && { notification_url: pb.baseUrl + '/api/webhook' }) }, crypto.randomUUID()); }
  catch (e) { await run("UPDATE orders SET status='cancelled' WHERE id=?", id); throw e; }
  const t = pay.point_of_interaction.transaction_data;
  await run('UPDATE orders SET mp_id=?,qr=?,qr_img=? WHERE id=?', String(pay.id), t.qr_code, t.qr_code_base64, id);
  res.json({ ok: true });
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
const checked = new Map();
app.get('/api/me', auth(false), async (req, res) => {
  // reserva caso o webhook falhe: consulta os pendentes no máximo a cada 20 s
  for (const o of await all("SELECT id,mp_id FROM orders WHERE user_id=? AND status='pending' AND mp_id IS NOT NULL ORDER BY id DESC LIMIT 5", req.user.id))
    if (Date.now() - (checked.get(o.id) || 0) > 20000) { checked.set(o.id, Date.now()); await sync(o.mp_id).catch(e => console.error(e.message)); }
  if(pb.configured)for(const o of await all("SELECT * FROM orders WHERE user_id=? AND method='pagbank' AND status='pending' AND pb_checkout IS NOT NULL ORDER BY id DESC LIMIT 5",req.user.id)){
    const k='pb:'+o.id;
    if(Date.now()-(checked.get(k)||0)>30000){checked.set(k,Date.now());await syncPBCheckout(o).catch(e=>console.error('Consulta PagBank:',e.message));}
  }
  const u = await one('SELECT email,balance FROM users WHERE id=?', req.user.id);
  if (!u) fail(401, 'Conta não encontrada');
  const orders = (await all('SELECT * FROM orders WHERE user_id=? ORDER BY id DESC LIMIT 50', req.user.id)).map(o => ({
    id: o.id, title: o.title, amount: o.amount, status: o.status, method:o.method,
    ...(o.status === 'pending' && { qr: o.qr, qr_img: o.qr_img, checkoutUrl:o.method==='pagbank'&&pb.isPaymentUrl(o.pb_url)?o.pb_url:undefined }),
    ...(o.status === 'paid' && o.type && { type: o.type, link: o.type === 'link' ? o.content : undefined }) }));
  res.json({ ...u, orders });
});
app.get('/api/download/:id', auth(false), async (req, res) => {
  const o = await one("SELECT content FROM orders WHERE id=? AND user_id=? AND status='paid' AND type='file'", Number(req.params.id), req.user.id);
  if (!o) fail(404, 'Arquivo não disponível');
  const f = JSON.parse(o.content);
  await downloadFile(db,f,res);
});

app.get('/api/admin', auth(true), async (req, res) => res.json({
  fileLimitMB:uploadLimit==='50mb'?50:5,
  paymentConfig:{mpConfigured,pagbankConfigured:pb.configured,pagbankReady:pb.configured&&(pb.sandbox||liveEnabled),liveEnabled,pagbankEnvironment:pb.environment,methods:pb.accepted,...await paymentState()},
  products: await all('SELECT id,name,category,price,type FROM products WHERE active=1'),
  orders: await all('SELECT o.id,o.title,o.amount,o.method,o.status,o.created,u.email FROM orders o JOIN users u ON u.id=o.user_id ORDER BY o.id DESC LIMIT 100')
}));
app.put('/api/admin/settings', auth(true), async (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0,100), contact = String(req.body?.contact || '').trim(), color = String(req.body?.color || '');
  if ((contact && (!isHttps(contact) || contact.length > 300)) || !/^#[0-9a-f]{6}$/i.test(color)) fail(400,'Confira o link HTTPS e a cor');
  for (const [k,v] of Object.entries({name,contact,color}))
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
app.post('/api/admin/products', auth(true), async (req, res) => {
  const body = req.body || {}, name = String(body.name || '').trim(), category = String(body.category || 'Geral').trim() || 'Geral', type = body.type, content = String(body.content || ''), cents = Math.round(Number(body.price) * 100);
  if (!name || name.length>150 || category.length>100 || !Number.isInteger(cents) || cents<100 || cents>1000000 || !['link','file'].includes(type) || content.length>3000 || (type==='link' ? !isHttps(content) : !await validFile(content)))
    fail(400,'Confira nome, preço (R$ 1 a R$ 10.000) e a entrega (link HTTPS ou arquivo enviado)');
  await run('INSERT INTO products(name,category,price,type,content) VALUES(?,?,?,?,?)', name, category, cents, type, content);
  res.json({ ok: true });
});
app.delete('/api/admin/products/:id', auth(true), async (req, res) => { await run('UPDATE products SET active=0 WHERE id=?', Number(req.params.id)); res.json({ ok: true }); });

app.use((err, req, res, next) => {
  if (!err.status) console.error("Erro interno:",err.code||err.name);
  if(res.headersSent)return next(err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Erro no servidor' });
});
const server=app.listen(E.PORT || 3000, '0.0.0.0', () => console.log('Loja no ar na porta ' + (E.PORT || 3000)));
for(const sig of ['SIGTERM','SIGINT'])process.once(sig,()=>{server.close(async()=>{await db.close();process.exit(0);});});

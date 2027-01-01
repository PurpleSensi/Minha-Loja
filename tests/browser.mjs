import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {createServer} from 'node:http';
import crypto from 'node:crypto';
import {chromium} from 'playwright';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const dir=await mkdtemp(path.join(tmpdir(),'loja-ui-')),base='http://127.0.0.1:17850';
const token='fake-sandbox-ui',checkouts=new Map(),orders=new Map();
const mock=createServer(async(req,res)=>{
 res.setHeader('Content-Type','application/json');
 if(req.headers.authorization!=='Bearer '+token){res.statusCode=401;return res.end('{}');}
 const url=new URL(req.url,'http://localhost');
 if(req.method==='POST'&&url.pathname==='/checkouts'){
   let raw='';for await(const c of req)raw+=c;const d=JSON.parse(raw),id='CHEC_UI_'+(checkouts.size+1);
   // IDs are intentionally alphanumeric/hyphen to match provider validation.
   const safeId=id.replaceAll('_','-').replace(/^CHEC-/,'CHEC_');
   const checkout={...d,id:safeId,status:'ACTIVE',orders:[],links:[{rel:'PAY',method:'GET',href:'https://sandbox.pagamento.pagbank.com.br/pagamento?code='+safeId}]};
   checkouts.set(safeId,checkout);return res.end(JSON.stringify(checkout));
 }
 if(url.pathname.startsWith('/checkouts/'))return res.end(JSON.stringify(checkouts.get(url.pathname.split('/').pop())||{}));
 if(url.pathname.startsWith('/orders/'))return res.end(JSON.stringify(orders.get(url.pathname.split('/').pop())||{}));
 res.statusCode=404;res.end('{}');
});
mock.listen(0,'127.0.0.1');await once(mock,'listening');
const env={...process.env,NODE_ENV:'test',LOJA_TEST_DB:dir,PORT:'17850',ADMIN_EMAIL:'admin@example.test',ADMIN_PASSWORD:'SenhaAdminTeste-123456',APP_SECRET:'teste-interface-segredo-0123456789',PAGBANK_TOKEN:token,PAGBANK_ENV:'sandbox',PAGBANK_API:'http://127.0.0.1:'+mock.address().port,PAGBANK_METHODS:'PIX',BASE_URL:'https://loja.example.test',RENDER_EXTERNAL_URL:'',PAYMENTS_LIVE_ENABLED:'false',MP_ACCESS_TOKEN:''};
let child,browser,logs='',errors=[];
try{
 child=spawn(process.execPath,['server.js'],{env,stdio:['ignore','pipe','pipe']});
 child.stdout.on('data',x=>logs+=x);child.stderr.on('data',x=>logs+=x);
 let ready=false;for(let i=0;i<100;i++){try{if((await fetch(base+'/health')).ok){ready=true;break;}}catch{}await sleep(100);}assert.ok(ready,'server ready');
 const exe=process.env.CHROMIUM_EXECUTABLE||undefined;
 browser=await chromium.launch({headless:true,...(exe?{executablePath:exe}:{}),args:['--no-sandbox']});
 let context=await browser.newContext({viewport:{width:1440,height:900}});
 let page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base+'/gestao');await page.locator('#adminEmail').fill(env.ADMIN_EMAIL);await page.locator('#adminPass').fill(env.ADMIN_PASSWORD);await page.locator('#adminRemember').check();await page.getByRole('button',{name:'Acessar painel'}).click();await page.locator('#dashboard').waitFor({state:'visible'});
 await page.locator('#pName').fill('Produto de teste');await page.locator('#pCat').fill('Digital');await page.locator('#pDesc').fill('Descrição de teste da entrega digital');await page.locator('#pPrice').fill('1');await page.locator('#pLink').fill('https://example.test/download');await page.locator('#saveProduct').click();await page.locator('#aProds').getByText('Produto de teste',{exact:true}).waitFor();
 await page.locator('#aProds').getByRole('button',{name:'Editar'}).click();await page.locator('#pName').fill('Produto atualizado');await page.locator('#saveProduct').click();await page.locator('#aProds').getByText('Produto atualizado',{exact:true}).waitFor();
 // Arquivo real enviado por interface, guardado no PostgreSQL de teste.
 await page.locator('#pName').fill('Arquivo de teste');await page.locator('#pPrice').fill('2');await page.locator('#pType').selectOption('file');
 await page.locator('#pFile').setInputFiles({name:'teste.txt',mimeType:'text/plain',buffer:Buffer.from('conteudo privado de teste')});
 await page.locator('#saveProduct').click();await page.locator('#aProds').getByText('Arquivo de teste',{exact:true}).waitFor();
 await page.reload();await page.locator('#dashboard').waitFor({state:'visible'});
 if(process.env.TEST_SCREENSHOTS)await page.screenshot({path:path.join(process.env.TEST_SCREENSHOTS,'admin-desktop.png'),fullPage:true});
 await page.goto(base);await page.locator('#products').getByText('Arquivo de teste',{exact:true}).waitFor();
 await page.locator('#loginOpen').click();await page.locator('[data-mode=register]').click();
 await page.locator('#email').fill('cliente-ui@example.test');await page.locator('#pass').fill('ClienteTeste-123');await page.locator('#remember').check();await page.locator('#authSubmit').click();await page.locator('#me').waitFor({state:'visible'});
 await page.locator('#search').fill('arquivo');assert.equal(await page.locator('[data-product]').count(),1);await page.locator('#search').fill('');
 // Intercepta apenas o falso checkout externo: nenhuma requisição sai para o PagBank real.
 await context.route('https://sandbox.pagamento.pagbank.com.br/**',route=>route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><html lang="pt-BR"><title>Checkout simulado</title><body><h1>Checkout simulado</h1></body></html>'}));
 await page.locator('[data-product]').filter({hasText:'Arquivo de teste'}).click();await page.locator('#methodPB input').check();
 await Promise.all([page.waitForURL('https://sandbox.pagamento.pagbank.com.br/**'),page.locator('#go').click()]);
 const checkout=[...checkouts.values()][0];assert.ok(checkout);
 const remote={id:'ORDE_UI1',reference_id:checkout.reference_id,items:checkout.items,charges:[{id:'CHAR_UI1',status:'PAID',amount:{value:200,currency:'BRL',summary:{paid:200,refunded:0}}}]};
 orders.set(remote.id,remote);checkout.orders=[{id:remote.id}];
 const body=JSON.stringify(remote),signature=crypto.createHash('sha256').update(token+'-'+body).digest('hex');
 const hook=await fetch(base+'/api/pagbank/webhook',{method:'POST',headers:{'Content-Type':'application/json','x-authenticity-token':signature},body});assert.equal(hook.status,200);
 await page.goto(base+'/?pagbank=retorno#me');await page.locator('#me').waitFor({state:'visible'});await page.getByRole('button',{name:'Baixar arquivo'}).waitFor();
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'Baixar arquivo'}).click();const file=await download;assert.equal(file.suggestedFilename(),'teste.txt');assert.equal(await readFile(await file.path(),'utf8'),'conteudo privado de teste');
 const state=await context.storageState();assert.ok(state.cookies.some(c=>c.name.includes('loja-cliente')&&c.httpOnly&&c.expires>Date.now()/1000));
 await context.close();
 context=await browser.newContext({storageState:state,viewport:{width:390,height:844},isMobile:true,hasTouch:true});page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base);await page.locator('#me').waitFor({state:'visible'});await page.getByRole('button',{name:'Baixar arquivo'}).waitFor();
 assert.equal(await page.locator('#loginOpen').isVisible(),false);
 const mobileWidth=await page.evaluate(()=>({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));assert.ok(mobileWidth.scroll<=mobileWidth.width+2,'sem rolagem horizontal no celular '+JSON.stringify(mobileWidth));
 if(process.env.TEST_SCREENSHOTS)await page.screenshot({path:path.join(process.env.TEST_SCREENSHOTS,'loja-mobile.png'),fullPage:true});
 await page.locator('#accountOpen').click();await page.locator('#currentPass').fill('ClienteTeste-123');await page.locator('#newPass').fill('ClienteNovaSenha-123');await page.locator('#confirmPass').fill('ClienteNovaSenha-123');await page.locator('#passwordForm .primary').click();await page.locator('#accountDialog').waitFor({state:'hidden'});
 await page.locator('#out').click();await page.locator('#loginOpen').waitFor({state:'visible'});await page.reload();await page.locator('#loginOpen').waitFor({state:'visible'});
 await page.goto(base+'/gestao');await page.locator('#dashboard').waitFor({state:'visible'});await page.locator('[data-tab=orders]').click();await page.locator('#aOrders').getByText('Pago',{exact:true}).waitFor();
 const adminWidth=await page.evaluate(()=>({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));assert.ok(adminWidth.scroll<=adminWidth.width+2,'sem rolagem horizontal do painel '+JSON.stringify(adminWidth));
 assert.deepEqual(errors,[]);
 console.log('Chromium: cadastro, edição, upload, login, retorno simulado, download, reabertura persistente, celular, troca de senha e painel aprovados.');
}catch(e){console.error(logs);throw e;}finally{if(browser)await browser.close();if(child&&child.exitCode===null){child.kill();await once(child,'exit');}await new Promise(r=>mock.close(r));await rm(dir,{recursive:true,force:true});}

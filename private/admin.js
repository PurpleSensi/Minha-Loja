'use strict';
const $=id=>document.getElementById(id),esc=s=>String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';'),brl=c=>(Number(c)/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'}),dt=s=>s?new Date(s).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo',dateStyle:'short',timeStyle:'short'}):'';
let signedIn=false,data={products:[],orders:[]},timer,editing=null,orderPage=1,orderPages=1;
const status={pending:'Pendente',paid:'Pago',cancelled:'Cancelado'};
function notify(msg){$('toast').textContent=msg;$('toast').hidden=false;clearTimeout(timer);timer=setTimeout(()=>$('toast').hidden=true,5000);}
function clearLocal(){signedIn=false;$('dashboard').hidden=true;$('adminLogin').hidden=false;$('adminOut').hidden=true;$('aProds').replaceChildren();$('aOrders').replaceChildren();data={products:[],orders:[]};resetForm();}
async function api(url,body,method){
 const raw=body instanceof File;
 const r=await fetch('/api/'+url,{method:method||(body?'POST':'GET'),credentials:'same-origin',headers:{'X-Loja-Request':'1',...(body?{'Content-Type':raw?'application/octet-stream':'application/json'}:{})},body:raw?body:body?JSON.stringify(body):undefined});
 const d=await r.json().catch(()=>({}));if(r.status===401&&url!=='admin/login')clearLocal();
 if(!r.ok)throw Object.assign(Error(d.error||'Erro na operação'),{status:r.status});return d;
}
function guard(fn){return async(...args)=>{try{await fn(...args);}catch(e){notify(e.message);}};}
function params(){return '?page='+orderPage+'&q='+encodeURIComponent($('orderSearch').value.trim())+'&status='+encodeURIComponent($('statusFilter').value);}
async function load(){
 data=await api('admin'+params());signedIn=true;const s=await api('store'),c=s.settings||{},pay=data.paymentConfig||{},stats=data.stats||{};
 $('fileLabel').textContent='Arquivo (até '+(data.fileLimitMB||5)+' MB)';
 $('enablePB').checked=!!pay.pagbank;$('enableMP').checked=!!pay.mercadopago;
 $('enablePB').disabled=!pay.pagbankReady;$('enableMP').disabled=!pay.mpConfigured;
 $('pbState').textContent=pay.pagbankConfigured&&!pay.pagbankReady?'Produção bloqueada até liberar PAYMENTS_LIVE_ENABLED':pay.pagbankConfigured?'Configurado · '+(pay.pagbankEnvironment==='sandbox'?'teste':'produção'):'Aguardando PAGBANK_TOKEN e BASE_URL HTTPS';
 $('mpState').textContent=pay.mpConfigured?'Configurado':'Token ausente, pagamentos reais bloqueados ou ambiente de teste';
 $('pbDetails').textContent=(pay.methods||[]).map(m=>({PIX:'PIX',CREDIT_CARD:'Cartão',BOLETO:'Boleto'})[m]).join(' · ');
 $('adminSandbox').hidden=!pay.sandbox;
 $('sName').value=c.name||'';$('sContact').value=c.contact||'';$('sDesc').value=c.description||'';$('sTerms').value=c.terms||'';$('sPrivacy').value=c.privacy||'';$('sColor').value=/^#[0-9a-f]{6}$/i.test(c.color)?c.color:'#16a34a';document.documentElement.style.setProperty('--a',$('sColor').value);
 $('statProducts').textContent=data.products.filter(p=>p.active===1).length;$('statOrders').textContent=stats.orders||0;$('statPaid').textContent=stats.paid||0;$('statSales').textContent=brl(stats.sales||0);$('statReceived').textContent=brl(stats.received||0);$('statCustomers').textContent=stats.customers||0;
 drawProducts();drawOrders(data);$('adminLogin').hidden=true;$('dashboard').hidden=false;$('adminOut').hidden=false;
}
function drawProducts(){
 const q=$('productSearch').value.trim().toLowerCase(),items=data.products.filter(p=>!q||[p.name,p.category].some(x=>String(x).toLowerCase().includes(q)));
 $('productsCount').textContent=data.products.filter(p=>p.active===1).length+' ativos';
 $('aProds').innerHTML=items.map(p=>'<article class="order"><div class="order-head"><div><h3>'+esc(p.name)+'</h3><small>'+esc(p.category)+' · '+(p.type==='file'?'Arquivo':'Link')+' · '+(p.active===1?'Ativo':'Inativo')+'</small></div><strong>'+brl(p.price)+'</strong></div>'+(p.description?'<p class="product-description">'+esc(p.description)+'</p>':'')+'<div class="order-actions"><button class="outline" data-edit="'+p.id+'">Editar</button><button class="outline '+(p.active===1?'danger':'')+'" data-toggle="'+p.id+'">'+(p.active===1?'Desativar':'Reativar')+'</button></div></article>').join('')||'<div class="empty">Nenhum produto encontrado.</div>';
}
function drawOrders(result){
 orderPages=result.pages||1;orderPage=result.page||1;$('adminPager').hidden=orderPages<2;$('adminPage').textContent=orderPage+' de '+orderPages;$('prevAdmin').disabled=orderPage<=1;$('nextAdmin').disabled=orderPage>=orderPages;
 $('aOrders').innerHTML=result.orders.length?'<table><thead><tr><th>Pedido</th><th>Cliente</th><th>Produto</th><th>Valor</th><th>Pagamento</th><th>Status</th><th>Data (Brasília)</th><th>Ação</th></tr></thead><tbody>'+result.orders.map(o=>'<tr><td>#'+o.id+'</td><td>'+esc(o.email)+'</td><td>'+esc(o.title)+'</td><td>'+brl(o.amount)+'</td><td>'+esc(({pix:'Mercado Pago',pagbank:'PagBank',saldo:'Saldo'})[o.method]||o.method)+'</td><td><span class="status '+esc(o.status)+'">'+esc(status[o.status]||o.status)+'</span></td><td>'+esc(dt(o.created))+'</td><td>'+(o.status==='pending'&&o.method!=='saldo'?'<button class="outline" data-check="'+o.id+'">Consultar</button>':'—')+'</td></tr>').join('')+'</tbody></table>':'<div class="empty">Nenhum pedido encontrado.</div>';
}
async function loadOrders(){const r=await api('admin/orders'+params());drawOrders(r);}
$('adminAuth').onsubmit=async e=>{e.preventDefault();const b=e.target.querySelector('button');b.disabled=true;$('loginError').hidden=true;try{await api('admin/login',{email:$('adminEmail').value,password:$('adminPass').value,remember:$('adminRemember').checked});$('adminPass').value='';await load();}catch(err){$('loginError').textContent=err.message;$('loginError').hidden=false;}finally{b.disabled=false;}};
$('adminOut').onclick=guard(async()=>{await api('admin/logout',{},'POST');clearLocal();});$('refreshAdmin').onclick=guard(load);
$('statusFilter').onchange=guard(async()=>{orderPage=1;await loadOrders();});$('searchOrders').onclick=guard(async()=>{orderPage=1;await loadOrders();});$('orderSearch').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();$('searchOrders').click();}};
$('prevAdmin').onclick=guard(async()=>{if(orderPage>1){orderPage--;await loadOrders();}});$('nextAdmin').onclick=guard(async()=>{if(orderPage<orderPages){orderPage++;await loadOrders();}});
$('aOrders').onclick=guard(async e=>{const b=e.target.closest('[data-check]');if(!b)return;b.disabled=true;try{const r=await api('admin/orders/'+b.dataset.check+'/check',{});notify('Estado: '+(status[r.status]||r.status));await load();}finally{b.disabled=false;}});
document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>{document.querySelectorAll('[data-tab]').forEach(x=>{x.setAttribute('aria-selected',String(x===b));$('tab-'+x.dataset.tab).hidden=x!==b;});});
function fileState(){
 const isFile=$('pType').value==='file',old=editing&&editing.type==='file';
 $('pFile').hidden=$('fileLabel').hidden=!isFile;$('pLink').hidden=$('linkLabel').hidden=isFile;$('pFile').required=isFile&&!old;$('pLink').required=!isFile;$('fileCurrent').hidden=!(isFile&&old);
 if(old){try{$('fileCurrent').textContent='Arquivo atual: '+JSON.parse(editing.content).name+' (selecione outro para substituir).';}catch{$('fileCurrent').textContent='Selecione um novo arquivo.';}}
}
function resetForm(){editing=null;$('addProduct').reset();$('pType').value='link';$('productFormTitle').textContent='Novo produto';$('saveProduct').textContent='Adicionar produto';$('cancelEdit').hidden=true;fileState();}
$('pType').onchange=fileState;$('cancelEdit').onclick=resetForm;$('productSearch').oninput=drawProducts;
$('settings').onsubmit=guard(async e=>{e.preventDefault();await api('admin/settings',{name:$('sName').value,contact:$('sContact').value,color:$('sColor').value,description:$('sDesc').value,terms:$('sTerms').value,privacy:$('sPrivacy').value},'PUT');await load();notify('Configurações salvas.');});
$('paymentSettings').onsubmit=guard(async e=>{e.preventDefault();await api('admin/payments',{mercadopago:$('enableMP').checked,pagbank:$('enablePB').checked},'PUT');await load();notify('Meios de pagamento salvos.');});
$('addProduct').onsubmit=guard(async e=>{
 e.preventDefault();const b=$('saveProduct');b.disabled=true;
 try{const type=$('pType').value;let content=$('pLink').value.trim();
 if(type==='file'){const f=$('pFile').files[0];if(f){const limit=data.fileLimitMB||5;if(f.size>limit*1024*1024)throw Error('O limite é '+limit+' MB.');content=(await api('admin/upload?name='+encodeURIComponent(f.name),f)).content;}else if(editing?.type==='file')content=editing.content;else throw Error('Escolha um arquivo.');}
 const payload={name:$('pName').value,category:$('pCat').value,description:$('pDesc').value,price:$('pPrice').value,type,content};
 if(editing)await api('admin/products/'+editing.id,payload,'PUT');else await api('admin/products',payload);
 resetForm();await load();notify('Produto salvo.');
 }finally{b.disabled=false;}
});
$('aProds').onclick=guard(async e=>{
 const b=e.target.closest('button');if(!b)return;
 if(b.dataset.edit){editing=data.products.find(x=>x.id===Number(b.dataset.edit));if(!editing)return;
 $('productFormTitle').textContent='Editar produto';$('saveProduct').textContent='Salvar edição';$('cancelEdit').hidden=false;
 $('pName').value=editing.name;$('pCat').value=editing.category;$('pDesc').value=editing.description||'';$('pPrice').value=(editing.price/100).toFixed(2);$('pType').value=editing.type;$('pLink').value=editing.type==='link'?editing.content:'';$('pFile').value='';fileState();$('addProduct').scrollIntoView({behavior:'smooth'});$('pName').focus({preventScroll:true});
 }else if(b.dataset.toggle){const p=data.products.find(x=>x.id===Number(b.dataset.toggle));if(!p)return;if(p.active===1&&!confirm('Desativar este produto? Pedidos existentes não serão removidos.'))return;await api('admin/products/'+p.id+'/active',{active:p.active!==1},'PATCH');await load();notify('Visibilidade atualizada.');}
});
try{sessionStorage.removeItem('lojaGestao');localStorage.removeItem('lojaGestao');}catch{}
load().catch(e=>{if(e.status!==401)notify(e.message);});

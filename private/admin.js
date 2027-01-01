'use strict';
const $=id=>document.getElementById(id),esc=s=>String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';'),brl=c=>(Number(c)/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
let token=sessionStorage.getItem('lojaGestao'),data={products:[],orders:[]},timer;
const status={pending:'Pendente',paid:'Pago',cancelled:'Cancelado'};
function notify(msg){$('toast').textContent=msg;$('toast').hidden=false;clearTimeout(timer);timer=setTimeout(()=>$('toast').hidden=true,5000);}
function logout(){token=null;sessionStorage.removeItem('lojaGestao');$('dashboard').hidden=true;$('adminLogin').hidden=false;$('adminOut').hidden=true;$('aProds').replaceChildren();$('aOrders').replaceChildren();data={products:[],orders:[]};}
async function api(url,body,method){const raw=body instanceof File;const r=await fetch('/api/'+url,{method:method||(body?'POST':'GET'),headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':raw?'application/octet-stream':'application/json'}:{})},body:raw?body:body?JSON.stringify(body):undefined});const d=await r.json().catch(()=>({}));if(r.status===401&&token)logout();if(!r.ok)throw Error(d.error||'Erro na operação');return d;}
function guard(fn){return async(...args)=>{try{await fn(...args);}catch(e){notify(e.message);}};}
async function load(){
 data=await api('admin');const s=await api('store'),c=s.settings||{},pay=data.paymentConfig||{};
 $('fileLabel').textContent='Arquivo (até '+(data.fileLimitMB||5)+' MB)';
 $('enablePB').checked=!!pay.pagbank;$('enableMP').checked=!!pay.mercadopago;
 $('enablePB').disabled=!pay.pagbankReady;$('enableMP').disabled=!pay.mpConfigured;
 $('pbState').textContent=pay.pagbankConfigured&&!pay.pagbankReady?'Produção bloqueada até liberar PAYMENTS_LIVE_ENABLED':pay.pagbankConfigured?'Configurado · '+(pay.pagbankEnvironment==='sandbox'?'teste':'produção'):'Aguardando PAGBANK_TOKEN e BASE_URL HTTPS';
 $('mpState').textContent=pay.mpConfigured?'Configurado':'Token ausente, pagamentos reais bloqueados ou ambiente de teste';
 $('pbDetails').textContent=(pay.methods||[]).map(m=>({PIX:'PIX',CREDIT_CARD:'Cartão',BOLETO:'Boleto'})[m]).join(' · ');

 $('sName').value=c.name||'';$('sContact').value=c.contact||'';$('sColor').value=/^#[0-9a-f]{6}$/i.test(c.color)?c.color:'#16a34a';document.documentElement.style.setProperty('--a',$('sColor').value);
 $('statProducts').textContent=data.products.length;$('statOrders').textContent=data.orders.length;$('statPaid').textContent=data.orders.filter(o=>o.status==='paid').length;$('productsCount').textContent=data.products.length+' ativos';
 $('aProds').innerHTML=data.products.map(p=>'<article class="order"><div class="order-head"><div><h3>'+esc(p.name)+'</h3><small>'+esc(p.category)+' · '+(p.type==='file'?'Arquivo':'Link')+'</small></div><strong>'+brl(p.price)+'</strong></div><div class="order-actions"><button class="outline danger" data-del="'+p.id+'">Desativar</button></div></article>').join('')||'<div class="empty">Nenhum produto cadastrado.</div>';drawOrders();
 $('adminLogin').hidden=true;$('dashboard').hidden=false;$('adminOut').hidden=false;
}
function drawOrders(){const f=$('statusFilter').value,items=data.orders.filter(o=>!f||f===o.status);$('aOrders').innerHTML=items.length?'<table><thead><tr><th>Pedido</th><th>Cliente</th><th>Produto</th><th>Valor</th><th>Pagamento</th><th>Status</th><th>Data (UTC)</th></tr></thead><tbody>'+items.map(o=>'<tr><td>#'+o.id+'</td><td>'+esc(o.email)+'</td><td>'+esc(o.title)+'</td><td>'+brl(o.amount)+'</td><td>'+esc(({pix:'Mercado Pago',pagbank:'PagBank',saldo:'Saldo'})[o.method]||o.method)+'</td><td><span class="status '+esc(o.status)+'">'+esc(status[o.status]||o.status)+'</span></td><td>'+esc(o.created)+'</td></tr>').join('')+'</tbody></table>':'<div class="empty">Nenhum pedido encontrado.</div>';}
$('adminAuth').onsubmit=async e=>{e.preventDefault();const b=e.target.querySelector('button');b.disabled=true;$('loginError').hidden=true;try{const d=await api('admin/login',{email:$('adminEmail').value,password:$('adminPass').value});token=d.token;sessionStorage.setItem('lojaGestao',token);$('adminPass').value='';await load();}catch(err){$('loginError').textContent=err.message;$('loginError').hidden=false;}finally{b.disabled=false;}};
$('adminOut').onclick=logout;$('refreshAdmin').onclick=guard(load);$('statusFilter').onchange=drawOrders;
document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>{document.querySelectorAll('[data-tab]').forEach(x=>{x.setAttribute('aria-selected',String(x===b));$('tab-'+x.dataset.tab).hidden=x!==b;});});
$('pType').onchange=()=>{const f=$('pType').value==='file';$('pFile').hidden=$('fileLabel').hidden=!f;$('pLink').hidden=$('linkLabel').hidden=f;$('pFile').required=f;$('pLink').required=!f;};
$('settings').onsubmit=guard(async e=>{e.preventDefault();await api('admin/settings',{name:$('sName').value,contact:$('sContact').value,color:$('sColor').value},'PUT');await load();notify('Configurações salvas.');});
$('paymentSettings').onsubmit=guard(async e=>{e.preventDefault();await api('admin/payments',{mercadopago:$('enableMP').checked,pagbank:$('enablePB').checked},'PUT');await load();notify('Meios de pagamento salvos.');});
$('addProduct').onsubmit=guard(async e=>{e.preventDefault();const b=e.target.querySelector('button');b.disabled=true;try{const type=$('pType').value;let content=$('pLink').value.trim();if(type==='file'){const f=$('pFile').files[0];if(!f)throw Error('Escolha um arquivo.');const limit=data.fileLimitMB||5;if(f.size>limit*1024*1024)throw Error('O limite é '+limit+' MB.');content=(await api('admin/upload?name='+encodeURIComponent(f.name),f)).content;}await api('admin/products',{name:$('pName').value,category:$('pCat').value,price:$('pPrice').value,type,content});e.target.reset();$('pType').onchange();await load();notify('Produto adicionado.');}finally{b.disabled=false;}});
$('aProds').onclick=guard(async e=>{const b=e.target.closest('[data-del]');if(b&&confirm('Desativar este produto? Pedidos existentes não serão removidos.')){await api('admin/products/'+b.dataset.del,null,'DELETE');await load();notify('Produto desativado.');}});
if(token)load().catch(e=>{logout();notify(e.message);});

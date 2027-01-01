'use strict';
const $=id=>document.getElementById(id),esc=s=>String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';'),brl=c=>(Number(c)/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
const dt=s=>s?new Date(s).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo',dateStyle:'short',timeStyle:'short'}):'';
let signedIn=false,payments={},products=[],selected=null,mode='login',afterAuth=false,last='',busy=false,timer,accountEmail='',page=1,pages=1,pendingCount=0,loadingMe=false,request=null;
const labels={pending:'Aguardando pagamento',paid:'Pago',cancelled:'Cancelado'};
const methods={pix:'Mercado Pago',pagbank:'PagBank',saldo:'Saldo'};
function notify(msg){$('toast').textContent=msg;$('toast').hidden=false;clearTimeout(timer);timer=setTimeout(()=>$('toast').hidden=true,5000);}
async function api(endpoint,body,method){
 const verb=method||(body?'POST':'GET');
 const r=await fetch('/api/'+endpoint,{method:verb,credentials:'same-origin',headers:{'X-Loja-Request':'1',...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
 const d=await r.json().catch(()=>({}));
 if(r.status===401&&(endpoint.startsWith('me')||endpoint==='orders')) clearLocal();
 if(!r.ok)throw Object.assign(Error(d.error||'Não foi possível concluir a operação.'),{status:r.status});
 return d;
}
function guard(fn){return async(...a)=>{try{await fn(...a)}catch(e){notify(e.message)}}}
function setBusy(value){busy=value;updateSummary();$('recharge').querySelector('button').disabled=value||!$('rechargeMethod').value;}
function clearLocal(){signedIn=false;accountEmail='';last='';page=1;pages=1;pendingCount=0;request=null;$('orders').replaceChildren();$('bal').textContent='R$ 0,00';renderAuth();}
async function logout(){await api('logout',{},'POST');clearLocal();notify('Você saiu da sua conta.');}
function renderAuth(){$('loginOpen').hidden=signedIn;$('out').hidden=!signedIn;$('ordersNav').hidden=!signedIn;$('me').hidden=!signedIn;}
function paymentUi(){
 $('methodPB').hidden=!payments.pagbank;$('methodMP').hidden=!payments.mercadopago;$('sandboxBanner').hidden=!payments.sandbox;
 $('pbMethods').textContent=(payments.pagbankMethods||[]).map(x=>({PIX:'PIX',CREDIT_CARD:'Cartão de crédito',BOLETO:'Boleto'})[x]).filter(Boolean).join(' · ')||'Checkout PagBank';
 const current=document.querySelector('[name=method]:checked');
 if(!current||current.closest('label').hidden||(current.value==='saldo'&&(payments.pagbank||payments.mercadopago)))document.querySelector('[name=method][value="'+(payments.pagbank?'pagbank':payments.mercadopago?'pix':'saldo')+'"]').checked=true;
 const rec=(payments.pagbank&&payments.pagbankMethods?.includes('PIX')?'<option value="pagbank">PagBank · PIX</option>':'')+(payments.mercadopago?'<option value="pix">Mercado Pago · PIX</option>':'');
 $('rechargeMethod').innerHTML=rec||'<option value="">Indisponível</option>';$('rechargeMethod').disabled=!rec;$('rec').disabled=!rec;$('rechargeUnavailable').hidden=!!rec;$('recharge').querySelector('button').disabled=!rec;
}
function updateSummary(){
 const p=products.find(x=>x.id===selected);$('selectedName').textContent=p?p.name:'Selecione um produto';$('selectedCategory').textContent=p?.category||'Explore o catálogo.';$('total').textContent=p?brl(p.price):'—';$('go').disabled=busy||!p;$('reviewOrder').hidden=!p;$('reviewTotal').textContent=p?brl(p.price):'';
 $('go').innerHTML=busy?'Aguarde…':'Continuar para pagamento <span aria-hidden="true">→</span>';
}
function drawProducts(){
 const q=$('search').value.trim().toLocaleLowerCase('pt-BR'),cat=$('category').value;
 const shown=products.filter(p=>(!cat||p.category===cat)&&(!q||[p.name,p.category,p.description].some(x=>String(x).toLocaleLowerCase('pt-BR').includes(q))));
 $('count').textContent=shown.length+' '+(shown.length===1?'produto':'produtos');
 $('products').innerHTML=shown.map(p=>'<button type="button" class="product-card'+(p.id===selected?' selected':'')+'" data-product="'+p.id+'" aria-pressed="'+(p.id===selected)+'"><span class="card-top"><span class="product-icon" aria-hidden="true">◈</span><span class="product-category">'+esc(p.category)+'</span></span><span class="product-name">'+esc(p.name)+'</span>'+(p.description?'<span class="product-description">'+esc(p.description)+'</span>':'')+'<span class="card-bottom"><span class="price">'+brl(p.price)+'</span><span class="select-indicator" aria-hidden="true">✓</span></span></button>').join('')||'<div class="empty"><strong>'+(products.length?'Nenhum produto encontrado':'Catálogo ainda vazio')+'</strong>'+(products.length?'Tente buscar outro nome ou categoria.':'Os produtos cadastrados na loja aparecerão aqui.')+'</div>';
 updateSummary();
}
async function load(){
 // Remove as antigas credenciais da V4 do armazenamento JavaScript: a V5 usa cookies HttpOnly.
 try{sessionStorage.removeItem('lojaCliente');localStorage.removeItem('lojaCliente');}catch{}
 const s=await api('store');products=s.products||[];payments=s.payments||{};paymentUi();const c=s.settings||{};
 $('name').textContent=$('footerName').textContent=document.title=c.name||'Minha Loja';
 if(c.description)$('storeDescription').textContent=c.description;
 if(/^#[0-9a-f]{6}$/i.test(c.color))document.documentElement.style.setProperty('--a',c.color);
 for(const [id,url] of [['contact',c.contact],['footerContact',c.contact],['termsLink',c.terms],['privacyLink',c.privacy]])if(url?.startsWith('https://')){$(id).href=url;$(id).hidden=false;}
 const cats=[...new Set(products.map(p=>p.category))];$('category').innerHTML='<option value="">Categorias</option>'+cats.map(c=>'<option value="'+esc(c)+'">'+esc(c)+'</option>').join('');
 if(!products.some(p=>p.id===selected))selected=null;drawProducts();
 try{await loadMe();}catch(e){if(e.status!==401)notify('Não foi possível restaurar a conta: '+e.message);}
 const returning=new URLSearchParams(location.search).get('pagbank')==='retorno'||location.hash==='#me';
 if(returning){
   history.replaceState(null,'',location.pathname+'#me');
   if(signedIn){$('me').scrollIntoView({behavior:'smooth'});notify('Confira a situação do pedido. A loja libera o produto após a confirmação.');}
   else openAuth();
 }
}
function openAuth(resume=false){afterAuth=resume;$('authError').hidden=true;setMode('login');if(!$('authDialog').open)$('authDialog').showModal();$('email').focus();}
function setMode(next){mode=next;document.querySelectorAll('[data-mode]').forEach(x=>x.classList.toggle('active',x.dataset.mode===mode));$('authTitle').textContent=mode==='login'?'Entrar na sua conta':'Crie sua conta';$('authText').textContent=mode==='login'?'Acompanhe suas compras e seus pedidos.':'Cadastre-se para realizar suas compras.';$('authSubmit').textContent=mode==='login'?'Entrar':'Criar conta';$('pass').autocomplete=mode==='login'?'current-password':'new-password';$('authError').hidden=true;}
$('authForm').onsubmit=async e=>{
 e.preventDefault();const b=$('authSubmit');b.disabled=true;$('authError').hidden=true;
 try{await api(mode,{email:$('email').value,password:$('pass').value,remember:$('remember').checked});$('pass').value='';$('authDialog').close();page=1;await loadMe();notify('Conta conectada.');if(afterAuth){afterAuth=false;$('go').focus();}else if(location.hash==='#me')$('me').scrollIntoView({behavior:'smooth'});}
 catch(err){$('authError').textContent=err.message;$('authError').hidden=false;if(!$('authDialog').open)notify(err.message);}
 finally{b.disabled=false;}
};
document.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>setMode(b.dataset.mode));
$('loginOpen').onclick=()=>openAuth();$('closeAuth').onclick=()=>$('authDialog').close();$('out').onclick=guard(logout);$('search').oninput=drawProducts;$('category').onchange=drawProducts;
$('products').onclick=e=>{const b=e.target.closest('[data-product]');if(b){selected=Number(b.dataset.product);drawProducts();$('products').querySelector('[data-product="'+selected+'"]')?.focus({preventScroll:true});}};
$('ordersNav').onclick=()=>{$('me').scrollIntoView({behavior:'smooth'});};$('refresh').onclick=guard(loadMe);
$('orderStatus').onchange=guard(async()=>{page=1;await loadMe();});$('prevOrders').onclick=guard(async()=>{if(page>1){page--;await loadMe();}});$('nextOrders').onclick=guard(async()=>{if(page<pages){page++;await loadMe();}});
async function loadMe(){
 if(loadingMe)return;loadingMe=true;
 try{
 const m=await api('me?page='+page+'&status='+encodeURIComponent($('orderStatus').value));signedIn=true;renderAuth();accountEmail=m.email;$('bal').textContent=brl(m.balance);pendingCount=m.pendingCount||0;pages=m.pages||1;
 $('orderPager').hidden=pages<2;$('prevOrders').disabled=page<=1;$('nextOrders').disabled=page>=pages;$('orderPage').textContent=page+' de '+pages;
 const html=(m.orders||[]).map(o=>'<article class="order"><div class="order-head"><div><h3>'+esc(o.title)+'</h3><small>Pedido #'+o.id+' · '+esc(methods[o.method]||o.method)+' · '+esc(dt(o.created))+'</small></div><div><strong>'+brl(o.amount)+'</strong> <span class="status '+esc(o.status)+'">'+esc(labels[o.status]||o.status)+'</span></div></div>'+
 (o.qr?(o.qr_img?'<img src="data:image/png;base64,'+esc(o.qr_img)+'" alt="QR Code PIX">':'')+'<input readonly aria-label="PIX copia e cola" value="'+esc(o.qr)+'"><button class="outline" data-copy="'+esc(o.qr)+'">Copiar código PIX</button>':'')+
 (o.checkoutUrl?'<div class="order-actions"><a class="primary" href="'+esc(o.checkoutUrl)+'" rel="noopener noreferrer">Continuar no PagBank ↗</a></div>':'')+
 (o.type==='link'&&String(o.link).startsWith('https://')?'<div class="order-actions"><a class="primary" href="'+esc(o.link)+'" target="_blank" rel="noopener noreferrer">Acessar produto ↗</a></div>':'')+
 (o.type==='file'?'<div class="order-actions"><button class="primary" data-dl="'+o.id+'">Baixar arquivo ↓</button></div>':'')+'</article>').join('')||'<div class="empty">Nenhum pedido nesta situação.</div>';
 if(html!==last)$('orders').innerHTML=last=html;
 }finally{loadingMe=false;}
}
async function order(body){
 if(!signedIn){openAuth(true);return;}if(busy)return;
 const fingerprint=JSON.stringify(body);
 if(!request||request.fingerprint!==fingerprint)request={fingerprint,id:crypto.randomUUID()};
 setBusy(true);
 try{const result=await api('orders',{...body,requestId:request.id});request=null;if(result.checkoutUrl){location.assign(result.checkoutUrl);return;}page=1;$('orderStatus').value='';await loadMe();$('me').scrollIntoView({behavior:'smooth'});notify('Pedido criado. Confira os detalhes abaixo.');}
 catch(e){if(e.status&&(e.status!==409||!e.message.includes('ainda está sendo criado')))request=null;throw e;}
 finally{setBusy(false);}
}
$('go').onclick=guard(async()=>{if(selected)await order({productId:selected,method:document.querySelector('[name=method]:checked').value});});
$('recharge').onsubmit=guard(async e=>{e.preventDefault();await order({recharge:$('rec').value,method:$('rechargeMethod').value});$('rec').value='';});
$('orders').onclick=guard(async e=>{const b=e.target.closest('button');if(!b)return;
 if(b.dataset.copy){if(navigator.clipboard)await navigator.clipboard.writeText(b.dataset.copy);else throw Error('Selecione e copie o código PIX no campo acima.');notify('Código PIX copiado.');}
 if(b.dataset.dl){const r=await fetch('/api/download/'+b.dataset.dl,{credentials:'same-origin'});if(!r.ok)throw Error('Arquivo não disponível.');const url=URL.createObjectURL(await r.blob()),a=document.createElement('a');a.href=url;const h=r.headers.get('content-disposition')||'',m=h.match(/filename\*=UTF-8''([^;]+)/i);a.download=m?decodeURIComponent(m[1]):(h.match(/filename="([^"]+)"/i)||[])[1]||(h.match(/filename=([^;]+)/i)||[])[1]?.trim()||'arquivo';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
});
$('accountOpen').onclick=()=>{$('accountEmail').textContent=accountEmail;$('passwordForm').reset();$('passError').hidden=true;$('accountDialog').showModal();};
$('closeAccount').onclick=()=>$('accountDialog').close();
$('passwordForm').onsubmit=async e=>{
 e.preventDefault();const b=e.target.querySelector('button.primary');b.disabled=true;$('passError').hidden=true;
 try{if($('newPass').value!==$('confirmPass').value)throw Error('As senhas não coincidem.');await api('account/password',{current:$('currentPass').value,password:$('newPass').value},'PUT');e.target.reset();$('accountDialog').close();notify('Senha alterada. As outras sessões foram encerradas.');}
 catch(err){$('passError').textContent=err.message;$('passError').hidden=false;}finally{b.disabled=false;}
};
load().catch(e=>{$('products').innerHTML='<div class="empty"><strong>Não foi possível carregar a loja</strong>'+esc(e.message)+'</div>';notify(e.message);});
setInterval(()=>{if(signedIn&&!busy&&pendingCount>0&&!document.hidden)loadMe().catch(()=>{});},15000);
window.addEventListener('pageshow',e=>{if(e.persisted)loadMe().catch(()=>{});});

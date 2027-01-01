'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#'+c.charCodeAt(0)+';');
const brl = c => (Number(c)/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
let token = sessionStorage.getItem('lojaCliente'), payments={}, products=[], selected=null, mode='login', afterAuth=false, last='', busy=false, timer;
const labels={pending:'Aguardando pagamento',paid:'Pago',cancelled:'Cancelado'};
function notify(msg){$('toast').textContent=msg;$('toast').hidden=false;clearTimeout(timer);timer=setTimeout(()=>$('toast').hidden=true,5000);}
async function api(endpoint,body,method){
 const r=await fetch('/api/'+endpoint,{method:method||(body?'POST':'GET'),headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
 const d=await r.json().catch(()=>({}));
 if(r.status===401&&token&&endpoint==='me') logout(false);
 if(!r.ok) throw Error(d.error||'Não foi possível concluir a operação.');
 return d;
}
function guard(fn){return async(...a)=>{try{await fn(...a)}catch(e){notify(e.message)}}}
function setBusy(value){busy=value;updateSummary();$('recharge').querySelector('button').disabled=value||!$('rechargeMethod').value;}
function logout(show=true){token=null;sessionStorage.removeItem('lojaCliente');last='';$('orders').replaceChildren();renderAuth();if(show)notify('Você saiu da sua conta.');}
function renderAuth(){$('loginOpen').hidden=!!token;$('out').hidden=!token;$('ordersNav').hidden=!token;$('me').hidden=!token;}
function paymentUi(){
 $('methodPB').hidden=!payments.pagbank;
 $('methodMP').hidden=!payments.mercadopago;
 $('sandboxBanner').hidden=!payments.sandbox;
 const pb=(payments.pagbankMethods||[]).map(x=>({PIX:'PIX',CREDIT_CARD:'Cartão de crédito',BOLETO:'Boleto'})[x]).filter(Boolean);
 $('pbMethods').textContent=pb.join(' · ')||'Checkout PagBank';
 const current=document.querySelector('[name=method]:checked');
 if(!current||current.value==='saldo'||current.closest('label').hidden){
   document.querySelector('[name=method][value="'+(payments.pagbank?'pagbank':payments.mercadopago?'pix':'saldo')+'"]').checked=true;
 }
 const rec=(payments.pagbank&&payments.pagbankMethods?.includes('PIX')?'<option value="pagbank">PagBank · PIX</option>':'')+(payments.mercadopago?'<option value="pix">Mercado Pago · PIX</option>':'');
 $('rechargeMethod').innerHTML=rec||'<option value="">Indisponível</option>';
 $('rechargeMethod').disabled=!rec;$('rec').disabled=!rec;$('rechargeUnavailable').hidden=!!rec;$('recharge').querySelector('button').disabled=!rec;
}
function updateSummary(){
 const p=products.find(x=>x.id===selected);$('selectedName').textContent=p?p.name:'Selecione um produto';$('selectedCategory').textContent=p?p.category:'Explore o catálogo.';$('total').textContent=p?brl(p.price):'—';$('go').disabled=busy||!p;$('reviewOrder').hidden=!p;$('reviewTotal').textContent=p?brl(p.price):'';
 $('go').innerHTML=busy?'Aguarde…':'Continuar para pagamento <span aria-hidden="true">→</span>';
}
function drawProducts(){
 const q=$('search').value.trim().toLocaleLowerCase('pt-BR'), cat=$('category').value;
 const shown=products.filter(p=>(!cat||p.category===cat)&&(!q||[p.name,p.category].some(s=>String(s).toLocaleLowerCase('pt-BR').includes(q))));
 $('count').textContent=shown.length+' '+(shown.length===1?'produto':'produtos');
 $('products').innerHTML=shown.map(p=>'<button type="button" class="product-card'+(p.id===selected?' selected':'')+'" data-product="'+p.id+'" aria-pressed="'+(p.id===selected)+'"><span class="card-top"><span class="product-icon" aria-hidden="true">◈</span><span class="product-category">'+esc(p.category)+'</span></span><span class="product-name">'+esc(p.name)+'</span><span class="card-bottom"><span class="price">'+brl(p.price)+'</span><span class="select-indicator" aria-hidden="true">✓</span></span></button>').join('')||
 '<div class="empty"><strong>'+(products.length?'Nenhum produto encontrado':'Catálogo ainda vazio')+'</strong>'+(products.length?'Tente buscar outro nome ou categoria.':'Os produtos cadastrados na loja aparecerão aqui.')+'</div>';
 updateSummary();
}
async function load(){
 const s=await api('store');products=s.products||[];payments=s.payments||{};paymentUi();const c=s.settings||{};
 $('name').textContent=$('footerName').textContent=document.title=c.name||'Minha Loja';
 if(/^#[0-9a-f]{6}$/i.test(c.color))document.documentElement.style.setProperty('--a',c.color);
 if(c.contact?.startsWith('https://')){$('contact').href=c.contact;$('contact').hidden=false;$('footerContact').href=c.contact;$('footerContact').hidden=false;}
 const cats=[...new Set(products.map(p=>p.category))];$('category').innerHTML='<option value="">Categorias</option>'+cats.map(c=>'<option value="'+esc(c)+'">'+esc(c)+'</option>').join('');
 if(!products.some(p=>p.id===selected))selected=null;drawProducts();renderAuth();
 if(token)await loadMe();
 if(new URLSearchParams(location.search).get('pagbank')==='retorno'){
   history.replaceState(null,'',location.pathname+'#me');
   if(token){$('me').scrollIntoView({behavior:'smooth'});notify('Confira a situação do pedido. O retorno do checkout não confirma o pagamento.');}
   else openAuth();
 }
}
function openAuth(resume=false){afterAuth=resume;$('authError').hidden=true;setMode('login');if(!$('authDialog').open)$('authDialog').showModal();$('email').focus();}
function setMode(next){mode=next;document.querySelectorAll('[data-mode]').forEach(x=>x.classList.toggle('active',x.dataset.mode===mode));$('authTitle').textContent=mode==='login'?'Entrar na sua conta':'Crie sua conta';$('authText').textContent=mode==='login'?'Acompanhe suas compras e seus pedidos.':'Cadastre-se para realizar suas compras.';$('authSubmit').textContent=mode==='login'?'Entrar':'Criar conta';$('pass').autocomplete=mode==='login'?'current-password':'new-password';$('authError').hidden=true;}
$('authForm').addEventListener('submit',async e=>{
 e.preventDefault();const b=$('authSubmit');b.disabled=true;$('authError').hidden=true;
 try{const d=await api(mode,{email:$('email').value,password:$('pass').value});token=d.token;sessionStorage.setItem('lojaCliente',token);$('pass').value='';$('authDialog').close();renderAuth();await loadMe();notify('Conta conectada.');if(afterAuth){afterAuth=false;notify('Conta conectada. Confira seu pedido e continue.');$('go').focus();}}
 catch(err){$('authError').textContent=err.message;$('authError').hidden=false;if(!$('authDialog').open)notify(err.message);}
 finally{b.disabled=false;}
});
document.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>setMode(b.dataset.mode));
$('loginOpen').onclick=()=>openAuth();$('closeAuth').onclick=()=>$('authDialog').close();$('out').onclick=()=>logout();$('search').oninput=drawProducts;$('category').onchange=drawProducts;
$('products').onclick=e=>{const b=e.target.closest('[data-product]');if(b){selected=Number(b.dataset.product);drawProducts();$('products').querySelector('[data-product="'+selected+'"]')?.focus({preventScroll:true});}};
$('ordersNav').onclick=()=>{$('me').scrollIntoView({behavior:'smooth'});};$('refresh').onclick=guard(loadMe);
async function loadMe(){
 if(!token)return;const m=await api('me');$('bal').textContent=brl(m.balance);
 const html=(m.orders||[]).map(o=>'<article class="order"><div class="order-head"><div><h3>'+esc(o.title)+'</h3><small>Pedido #'+o.id+' · '+esc(({pix:'Mercado Pago',pagbank:'PagBank',saldo:'Saldo'})[o.method]||'')+'</small></div><div><strong>'+brl(o.amount)+'</strong> <span class="status '+esc(o.status)+'">'+esc(labels[o.status]||o.status)+'</span></div></div>'+
 (o.qr?(o.qr_img?'<img src="data:image/png;base64,'+esc(o.qr_img)+'" alt="QR Code PIX">':'')+'<input readonly aria-label="PIX copia e cola" value="'+esc(o.qr)+'"><button class="outline" data-copy="'+esc(o.qr)+'">Copiar código PIX</button>':'')+
 (o.checkoutUrl?'<div class="order-actions"><a class="primary" href="'+esc(o.checkoutUrl)+'" rel="noopener noreferrer">Continuar no PagBank ↗</a></div>':'')+
 (o.type==='link'&&String(o.link).startsWith('https://')?'<div class="order-actions"><a class="primary" href="'+esc(o.link)+'" target="_blank" rel="noopener noreferrer">Acessar produto ↗</a></div>':'')+
 (o.type==='file'?'<div class="order-actions"><button class="primary" data-dl="'+o.id+'">Baixar arquivo ↓</button></div>':'')+'</article>').join('')||'<div class="empty">Você ainda não tem pedidos.</div>';
 if(html!==last){$('orders').innerHTML=last=html;}
}
async function order(body){if(!token){openAuth(true);return;}if(busy)return;setBusy(true);try{const result=await api('orders',body);if(result.checkoutUrl){location.assign(result.checkoutUrl);return;}await loadMe();$('me').scrollIntoView({behavior:'smooth'});notify('Pedido criado. Confira os detalhes abaixo.');}finally{setBusy(false);}}
$('go').onclick=guard(async()=>{if(!selected)return;await order({productId:selected,method:document.querySelector('[name=method]:checked').value});});
$('recharge').onsubmit=guard(async e=>{e.preventDefault();await order({recharge:$('rec').value,method:$('rechargeMethod').value});$('rec').value='';});
$('orders').onclick=guard(async e=>{const b=e.target.closest('button');if(!b)return;
 if(b.dataset.copy){if(navigator.clipboard)await navigator.clipboard.writeText(b.dataset.copy);else throw Error('Selecione e copie o código PIX no campo acima.');notify('Código PIX copiado.');}
 if(b.dataset.dl){const r=await fetch('/api/download/'+b.dataset.dl,{headers:{Authorization:'Bearer '+token}});if(!r.ok)throw Error('Arquivo não disponível.');const url=URL.createObjectURL(await r.blob()),a=document.createElement('a');a.href=url;const h=r.headers.get('content-disposition')||'',m=h.match(/filename\*=UTF-8''([^;]+)/i);a.download=m?decodeURIComponent(m[1]):(h.match(/filename="([^"]+)"/)||[])[1]||'arquivo';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
});
load().catch(e=>{$('products').innerHTML='<div class="empty"><strong>Não foi possível carregar a loja</strong>'+esc(e.message)+'</div>';notify(e.message);});
setInterval(()=>{if(token&&!busy)loadMe().catch(()=>{});},8000);

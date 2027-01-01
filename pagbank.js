import crypto from 'node:crypto';

const E=process.env;
const token=String(E.PAGBANK_TOKEN||'').trim();
export const environment=String(E.PAGBANK_ENV||'sandbox').trim().toLowerCase();
if(token&&!['sandbox','production'].includes(environment)) throw Error('PAGBANK_ENV deve ser sandbox ou production');
export const sandbox=!!token&&environment==='sandbox';
const apiBase=E.NODE_ENV==='test'&&sandbox&&E.PAGBANK_API?E.PAGBANK_API:
 environment==='production'?'https://api.pagseguro.com':'https://sandbox.api.pagseguro.com';
const methods=(E.PAGBANK_METHODS||'PIX,CREDIT_CARD,BOLETO').split(',').map(x=>x.trim().toUpperCase()).filter(Boolean);
export const accepted=[...new Set(methods)];
if(token&&(!accepted.length||accepted.some(x=>!['PIX','CREDIT_CARD','BOLETO'].includes(x))))throw Error('PAGBANK_METHODS inválido. Use PIX,CREDIT_CARD,BOLETO.');
export let baseUrl='';
try {
 const u=new URL(E.BASE_URL||E.RENDER_EXTERNAL_URL||'');
 if(u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash&&u.pathname.replace(/\//g,'')==='') baseUrl=u.origin;
}catch{}
export const configured=!!token&&!!baseUrl&&(baseUrl+'/api/pagbank/webhook').length<=100;
const routeError=(status,msg)=>Object.assign(Error(msg),{status});
export function isPaymentUrl(value){
 try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&['pagbank.com.br','pagseguro.com.br','pagseguro.uol.com.br'].some(h=>u.hostname===h||u.hostname.endsWith('.'+h));}catch{return false;}
}
export const orderIdValid=id=>typeof id==='string'&&/^ORDE_[A-Za-z0-9-]{1,100}$/.test(id);
export const chargeIdValid=id=>typeof id==='string'&&/^CHAR_[A-Za-z0-9-]{1,100}$/.test(id);
export const checkoutIdValid=id=>typeof id==='string'&&/^CHEC_[A-Za-z0-9-]{1,100}$/.test(id);
async function request(route,body){
 if(!configured)throw routeError(503,'PagBank ainda não configurado: confira o token e BASE_URL HTTPS.');
 let r;
 try{r=await fetch(apiBase+route,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(12000),headers:{Authorization:'Bearer '+token,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});}
 catch{throw routeError(502,'PagBank indisponível. Tente novamente mais tarde.');}
 if(!r.ok){console.error('PagBank HTTP',r.status,route.split('?')[0].split('/').slice(0,2).join('/'));throw routeError(502,r.status===401?'PagBank recusou a autenticação. Confira se o token corresponde ao ambiente de teste ou produção.':r.status===403?'PagBank recusou o acesso. Confira as permissões e a homologação da conta.':'PagBank não aceitou a operação. Verifique as configurações.');}
 try{return await r.json();}catch{throw routeError(502,'Resposta inválida do PagBank.');}
}
export async function createCheckout({reference,title,amount,recharge}){
 const selected=recharge?accepted.filter(m=>m==='PIX'):accepted;
 if(!selected.length)throw routeError(503,'Recarga PIX pelo PagBank não está habilitada.');
 const webhook=baseUrl+'/api/pagbank/webhook';
 const body={reference_id:reference,customer_modifiable:true,
  items:[{reference_id:reference,name:String(title).slice(0,100),quantity:1,unit_amount:amount}],
  payment_methods:selected.map(type=>({type})),redirect_url:baseUrl+'/?pagbank=retorno#me',return_url:baseUrl+'/?pagbank=retorno#me',
  notification_urls:[webhook],payment_notification_urls:[webhook]};
 if(selected.includes('CREDIT_CARD'))body.payment_methods_configs=[{type:'CREDIT_CARD',config_options:[{option:'INSTALLMENTS_LIMIT',value:'1'}]}];
 const d=await request('/checkouts',body);
 const url=d.links?.find(l=>l.rel==='PAY'&&l.method==='GET')?.href;
 if(d.reference_id!==reference||!checkoutIdValid(d.id)||!isPaymentUrl(url))throw routeError(502,'Checkout retornado pelo PagBank não pôde ser validado.');
 return {id:d.id,url};
}
export const getCheckout=id=>request('/checkouts/'+encodeURIComponent(id)+'?limit=100');
export const getOrder=id=>request('/orders/'+encodeURIComponent(id));
export const getCharge=id=>request('/charges/'+encodeURIComponent(id));

let cachedKey=null,lastKeyAttempt=0,keyRequest=null;
async function publicKey(force=false){
 const now=Date.now();
 if(cachedKey&&(!force&&now-cachedKey.time<3600000))return cachedKey.key;
 if(keyRequest)return keyRequest;
 if(now-lastKeyAttempt<15000)return cachedKey?.key||null;
 lastKeyAttempt=now;
 keyRequest=(async()=>{
  try{
   const d=await request('/public-keys?type=webhook');
   const key=crypto.createPublicKey({key:Buffer.from(d.public_key,'base64'),format:'der',type:'spki'});
   if(key.asymmetricKeyType!=='ec')throw Error('Chave inesperada');
   cachedKey={key,time:now};return key;
  }catch{return cachedKey&&now-cachedKey.time<86400000?cachedKey.key:null;}
 })();
 try{return await keyRequest;}finally{keyRequest=null;}
}
function verifyAny(raw,signature,key){
 if(!key)return false;
 return String(signature).split(',').map(x=>x.trim()).filter(x=>x.length<=512&&/^[A-Za-z0-9+/]+={0,2}$/.test(x)).slice(0,10).some(s=>{
  try{return crypto.verify('sha256',raw,key,Buffer.from(s,'base64'));}catch{return false;}
 });
}
export async function verifyWebhook(raw,headers){
 if(!configured||!Buffer.isBuffer(raw))return false;
 if(headers['x-payload-signature']!==undefined){
  const header=headers['x-payload-signature'];
  if(!header)return false;
  if(verifyAny(raw,header,await publicKey()))return true;
  return verifyAny(raw,header,await publicKey(true));
 }
 // Compatibilidade com o formato antigo documentado especificamente para Checkout.
 const given=String(headers['x-authenticity-token']||'');
 if(!/^[a-fA-F0-9]{64}$/.test(given))return false;
 const expected=crypto.createHash('sha256').update(token+'-').update(raw).digest();
 return crypto.timingSafeEqual(expected,Buffer.from(given,'hex'));
}
export function isPaidCharge(charge,expected){
 if(!chargeIdValid(charge?.id)||charge.status!=='PAID')return false;
 const a=charge.amount;
 return a?.currency==='BRL'&&a.value===expected&&a.summary?.paid===expected&&a.summary?.refunded===0;
}

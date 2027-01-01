import crypto from 'node:crypto';
import {promisify} from 'node:util';
const scrypt=promisify(crypto.scrypt);
const E=process.env;
export const hmac=s=>crypto.createHmac('sha256',E.APP_SECRET).update(s).digest('base64url');
export const same=(a,b)=>{const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&crypto.timingSafeEqual(x,y);};
export async function hashPass(p,salt=crypto.randomBytes(16).toString('hex')){return salt+':'+(await scrypt(p,salt,32)).toString('hex');}
const DAY=86400000,HOUR=3600000;
export function authSystem(db,sandbox){
  const secure=E.NODE_ENV==='production'||/^https:\/\//.test(E.RENDER_EXTERNAL_URL||'');
  const key=admin=>(secure?'__Host-':'')+'loja-'+(admin?'gestao':'cliente')+'-'+(sandbox?'teste':'real');
  const options={httpOnly:true,secure,sameSite:'lax',path:'/'};
  const digest=(raw,admin)=>hmac((sandbox?'sandbox:':'prod:')+(admin?'admin:'+hmac(E.ADMIN_PASSWORD)+':':'customer:')+raw);
  function read(req,admin){
    const part=String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(key(admin)+'='));
    const raw=part?.slice(key(admin).length+1);return raw&&/^[A-Za-z0-9_-]{43}$/.test(raw)?raw:null;
  }
  async function revoke(req,res,admin){
    const raw=read(req,admin);if(raw)await db.run('DELETE FROM sessions WHERE token_hash=?',digest(raw,admin));
    res.clearCookie(key(admin),options);
  }
  let lastClean=0;
  async function cleanup(){
    if(Date.now()-lastClean<10*60e3)return;lastClean=Date.now();
    await db.run('DELETE FROM sessions WHERE expires<=CURRENT_TIMESTAMP');
    await db.run('DELETE FROM auth_limits WHERE expires<=CURRENT_TIMESTAMP');
  }
  async function issue(req,res,{admin=false,id=null,remember=false}){
    await revoke(req,res,admin);
    await cleanup();
    const raw=crypto.randomBytes(32).toString('base64url');
    const ms=admin?(remember?12*HOUR:2*HOUR):(remember?30*DAY:DAY);
    await db.run('INSERT INTO sessions(token_hash,user_id,admin,remember,expires) VALUES(?,?,?,?,?)',digest(raw,admin),id,admin,remember,new Date(Date.now()+ms));
    res.cookie(key(admin),raw,{...options,...(remember?{maxAge:ms}:{})});
  }
  function auth(admin){
    return async(req,res,next)=>{
      const raw=read(req,admin);
      if(!raw)return res.status(401).json({error:'Entre na sua conta'});
      const session=await db.one('SELECT user_id,admin,remember FROM sessions WHERE token_hash=? AND admin=? AND expires>CURRENT_TIMESTAMP',digest(raw,admin),admin);
      if(!session){res.clearCookie(key(admin),options);return res.status(401).json({error:'Sessão expirada, entre novamente'});}
      req.user={id:session.user_id,admin,remember:session.remember};next();
    };
  }
  // Limite persistente por IP e operação. O IP não é armazenado em claro.
  function limit(scope,max){
    return async(req,res,next)=>{
      await cleanup();
      const k=hmac('limit:'+scope+':'+req.ip), until=new Date(Date.now()+15*60000);
      const row=await db.one('INSERT INTO auth_limits(key,attempts,expires) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET attempts=CASE WHEN auth_limits.expires<=CURRENT_TIMESTAMP THEN 1 ELSE auth_limits.attempts+1 END,expires=CASE WHEN auth_limits.expires<=CURRENT_TIMESTAMP THEN excluded.expires ELSE auth_limits.expires END RETURNING attempts',k,until);
      if(row.attempts>max)return res.status(429).json({error:'Muitas tentativas. Aguarde 15 minutos.'});
      next();
    };
  }
  return {auth,issue,revoke,limit};
}

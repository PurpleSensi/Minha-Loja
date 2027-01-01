import { existsSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
if (existsSync('.env')) { console.error('Já existe um arquivo .env. Nenhum dado foi alterado. Edite ADMIN_EMAIL e ADMIN_PASSWORD para recuperar o acesso.'); process.exit(1); }
const rl = createInterface({input:process.stdin,output:process.stdout});
const email = (await rl.question('E-mail do administrador: ')).trim().toLowerCase();
rl.close();
if (!/^\S+@\S+\.\S+$/.test(email) || /[\r\n#"'=]/.test(email) || email.length > 254) { console.error('Informe um e-mail válido.'); process.exit(1); }
const password = randomBytes(18).toString('base64url'), secret = randomBytes(48).toString('hex');
writeFileSync('.env', 'ADMIN_EMAIL='+email+'\nADMIN_PASSWORD='+password+'\nAPP_SECRET='+secret+'\nMP_ACCESS_TOKEN=\nMP_WEBHOOK_SECRET=\nPAGBANK_TOKEN=\nPAGBANK_ENV=sandbox\nPAGBANK_METHODS=PIX,CREDIT_CARD,BOLETO\nBASE_URL=\nPORT=3000\nDATABASE_URL=\nPAYMENTS_LIVE_ENABLED=false\nFILES_STORAGE=postgres\n', {mode:0o600,flag:'wx'});
console.log('\nConfiguração criada. Guarde as credenciais em local seguro.\nE-mail: '+email+'\nSenha: '+password+'\nPainel local: http://localhost:3000/gestao\nPreencha DATABASE_URL no .env antes de iniciar. Não compartilhe seu .env.');

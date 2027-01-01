import {S3Client,PutObjectCommand,GetObjectCommand,DeleteObjectCommand} from '@aws-sdk/client-s3';
import {pipeline} from 'node:stream/promises';
import crypto from 'node:crypto';
const mode=process.env.FILES_STORAGE||'postgres';
if(!['postgres','s3'].includes(mode))throw Error('FILES_STORAGE inválido.');
const bucket=process.env.LOJA_BUCKET;
const s3=mode==='s3'?new S3Client({region:process.env.AWS_REGION,endpoint:process.env.AWS_ENDPOINT_URL_S3,forcePathStyle:true}):null;
if(s3&&(!bucket||!process.env.AWS_REGION))throw Error('Configure LOJA_BUCKET e AWS_REGION.');
const error=(status,message)=>Object.assign(Error(message),{status});
export const uploadLimit=mode==='s3'?'50mb':'5mb';
export async function saveFile(db,name,data){
  const stored=crypto.randomUUID();
  if(s3){
    const key=db.schema+'/'+stored;
    await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:data,ContentType:'application/octet-stream'}));
    try{await db.run('INSERT INTO files(id,name,size,storage,object_key) VALUES(?,?,?,?,?)',stored,name,data.length,'s3',key);}
    catch(e){await s3.send(new DeleteObjectCommand({Bucket:bucket,Key:key})).catch(()=>{});throw e;}
  }else{
    await db.transaction(async tx=>{
      await tx.query('SELECT pg_advisory_xact_lock(821193)');
      const {total}=await tx.one("SELECT COALESCE(SUM(size),0) AS total FROM files WHERE storage='postgres'");
      if(Number(total)+data.length>50*1024*1024)throw error(413,'Limite total de arquivos no banco atingido. Configure armazenamento S3 ou use links HTTPS.');
      await tx.run('INSERT INTO files(id,name,size,storage,data) VALUES(?,?,?,?,?)',stored,name,data.length,'postgres',data);
    });
  }
  return {stored,name};
}
export async function storedFile(db,f){
  if(!f||typeof f.stored!=='string'||!/^[a-f0-9-]{36}$/i.test(f.stored))return null;
  return db.one('SELECT id,name,size,storage,object_key FROM files WHERE id=?',f.stored);
}
export async function downloadFile(db,f,res){
  const meta=await storedFile(db,f);
  if(!meta)throw error(404,'Arquivo não disponível');
  if(meta.storage==='s3'){
    if(!s3)throw error(503,'Armazenamento S3 não configurado.');
    const object=await s3.send(new GetObjectCommand({Bucket:bucket,Key:meta.object_key}));
    res.attachment(meta.name).type('application/octet-stream');
    return pipeline(object.Body,res);
  }
  const row=await db.one('SELECT data FROM files WHERE id=?',meta.id);
  if(!row?.data)throw error(404,'Arquivo não disponível');
  res.attachment(meta.name).type('application/octet-stream').send(Buffer.from(row.data));
}

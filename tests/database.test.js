import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openDatabase} from '../db.js';
test('PostgreSQL: dados persistentes, ambiente separado e transações atômicas', async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),'loja-pg-'));
  process.env.NODE_ENV='test';process.env.LOJA_TEST_DB=dir;
  let db;
  try{
    db=await openDatabase(false);
    const {lastInsertRowid:id}=await db.run('INSERT INTO users(email,pass,balance) VALUES(?,?,?) RETURNING id','a@example.test','hash',100);
    await assert.rejects(db.transaction(async tx=>{
      await tx.run('UPDATE users SET balance=balance-? WHERE id=?',50,id);
      throw Error('rollback');
    }));
    assert.equal((await db.one('SELECT balance FROM users WHERE id=?',id)).balance,100);
    const purchases=await Promise.all([1,2].map(()=>db.transaction(async tx=>{
      return (await tx.run('UPDATE users SET balance=balance-? WHERE id=? AND balance>=?',80,id,80)).changes;
    })));
    assert.equal(purchases.reduce((a,b)=>a+b,0),1);
    await db.close();db=null;
    db=await openDatabase(true);
    assert.equal((await db.all('SELECT * FROM users')).length,0);
    await db.run('INSERT INTO users(email,pass,balance) VALUES(?,?,?)','a@example.test','hash',999);
    await db.close();db=null;
    db=await openDatabase(false);
    assert.equal((await db.one('SELECT balance FROM users WHERE id=?',id)).balance,20);
  }finally{if(db)await db.close();await rm(dir,{recursive:true,force:true});}
});

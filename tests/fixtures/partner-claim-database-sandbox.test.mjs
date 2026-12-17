import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
const runbookFixture = new URL('./partner-claim-database-sandbox.sql',import.meta.url);
const baseSchema=process.env.DPW_PORTAL_SCHEMA;
const user='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const other='bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb';
const c1='cccccccc-cccc-4ccc-accc-cccccccccccc';
const c2='dddddddd-dddd-4ddd-addd-dddddddddddd';
async function db() {
  assert.ok(baseSchema,'DPW_PORTAL_SCHEMA must point to the PR #10 baseline migration');
  const p=new PGlite();
  await p.exec('create role anon; create role authenticated; create role service_role;');
  await p.exec(await readFile(baseSchema,'utf8'));
  await p.exec(await readFile(runbookFixture,'utf8'));
  await p.query('insert into claim_sandbox.identities values ($1,$2,true,false),($3,$4,true,true)',[user,'partner@example.test',other,'staff@example.test']);
  return p;
}
async function proof(p,id,email,expiry="interval '4 minutes'") {
  await p.query("insert into claim_sandbox.proofs(id,email,code_mac,expires_at,attempts_remaining) values($1,$2,decode(repeat('aa',32),'hex'),clock_timestamp()+"+expiry+",3)",[id,email]);
}
async function redeem(p,id,code='aa') {
  return (await p.query("select claim_sandbox.redeem($1,decode(repeat($2,32),'hex')) as ok",[id,code])).rows[0].ok;
}
async function bind(p,id,who,email,customer='cus_fixture',sub='sub_fixture') {
  return (await p.query('select claim_sandbox.bind($1,$2,$3,$4,$5) as ok',[id,who,email,customer,sub])).rows[0].ok;
}
test('SQL spends failed attempts; expiration and wrong-code exhaustion stop redemption',async()=>{
  const p=await db(); try {
    await proof(p,c1,'partner@example.test');
    for(let i=0;i<3;i++) assert.equal(await redeem(p,c1,'bb'),false);
    assert.equal(await redeem(p,c1),false);
    assert.equal((await p.query('select attempts_remaining from claim_sandbox.proofs')).rows[0].attempts_remaining,0);
    await proof(p,c2,'partner@example.test',"-interval '1 second'");
    assert.equal(await redeem(p,c2),false);
  } finally {await p.close();}
});
test('SQL lease and binding are once-only; stable map in the actual DPW table',async()=>{
  const p=await db(); try {
    await proof(p,c1,'partner@example.test');
    assert.equal(await bind(p,c1,user,'partner@example.test'),false);
    const results=await Promise.all([redeem(p,c1),redeem(p,c1)]);
    assert.deepEqual(results.sort(),[false,true]);
    assert.equal(await bind(p,c1,user,'invalid@example.test'),false);
    assert.equal(await bind(p,c1,other,'partner@example.test'),false);
    const bindings=await Promise.all([bind(p,c1,user,'partner@example.test'),bind(p,c1,user,'partner@example.test')]);
    assert.deepEqual(bindings.sort(),[false,true]);
    const rows=(await p.query('select customer_id,subscription_id,user_id,email from public.dpw_partners')).rows;
    assert.deepEqual(rows,[{customer_id:'cus_fixture',subscription_id:'sub_fixture',user_id:user,email:'partner@example.test'}]);
    await proof(p,c2,'partner@example.test');
    assert.equal(await redeem(p,c2),true);
    assert.equal(await bind(p,c2,user,'partner@example.test','cus_other','sub_other'),false);
    assert.equal((await p.query('select count(*)::int n from public.dpw_partners')).rows[0].n,1);
  } finally {await p.close();}
});
test('staff identities and anonymous database clients stay outside claims',async()=>{
  const p=await db(); try {
    await proof(p,c1,'staff@example.test');
    assert.equal(await redeem(p,c1),true);
    assert.equal(await bind(p,c1,other,'staff@example.test'),false);
    await p.exec('set role anon');
    await assert.rejects(p.query("select claim_sandbox.redeem($1,decode(repeat('aa',32),'hex'))",[c1]),/permission denied/);
  } finally {await p.close();}
});

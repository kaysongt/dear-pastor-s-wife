import test from 'node:test';
import assert from 'node:assert/strict';
import { staffAllowed } from '../supabase/functions/dpw-staff/auth.mjs';
const id = '00000000-0000-4000-8000-000000000001', other = '00000000-0000-4000-8000-000000000002';
const now = Date.parse('2026-01-01T00:00:00Z');
const user = { id, email_confirmed_at: new Date(now).toISOString(), last_sign_in_at: new Date(now).toISOString(), app_metadata: {dpw_role:'staff'} };
test('confirmed allowlisted staff passes',()=>assert.equal(staffAllowed(user,id,now),true));
test('only server-managed staff role qualifies',()=> {
  assert.equal(staffAllowed({...user,app_metadata:{}},id,now),false);
  assert.equal(staffAllowed({...user,app_metadata:{},user_metadata:{dpw_role:'staff'}},id,now),false);
});
test('unconfirmed, stale, missing, malformed and unlisted identities are denied',()=>{
  assert.equal(staffAllowed({...user,email_confirmed_at:null},id,now),false);
  assert.equal(staffAllowed(user,id,now+600000),false);
  assert.equal(staffAllowed(user,id,now-1),false);
  assert.equal(staffAllowed(user,'',now),false);
  assert.equal(staffAllowed(user,id+',bad',now),false);
  assert.equal(staffAllowed(user,other,now),false);
});

const enc = new TextEncoder();
const DAY = 86400;
const EVENTS = new Set(['checkout.session.completed','checkout.session.async_payment_succeeded']);
const fail = (message, status=400) => new Response(message,{status,headers:{'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});
const hex = bytes => [...new Uint8Array(bytes)].map(n=>n.toString(16).padStart(2,'0')).join('');
const importKey = secret => crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
const sign = async (key,payload) => hex(await crypto.subtle.sign('HMAC',key,enc.encode(payload)));
const verify = (key,payload,sig) => /^[0-9a-f]{64}$/.test(sig) && crypto.subtle.verify('HMAC',key,Uint8Array.from(sig.match(/../g),x=>parseInt(x,16)),enc.encode(payload));
export function devotional({secret,webhookSecret,link,price,product,expectedAccount,live,publicUrl,retrieve,claim,release,done,send,readPdf,now=()=>Math.floor(Date.now()/1000)}) {
  if (!secret || secret.length<32 || !webhookSecret || !link || !price || !product || !expectedAccount || !publicUrl) throw Error('Missing devotional configuration');
  const tk=importKey(secret), wk=importKey(webhookSecret);
  const sessionId = s=>/^cs_(?:test|live)_[A-Za-z0-9]+$/.test(s??'') && s.startsWith(live?'cs_live_':'cs_test_');
  const charge = s => s.payment_intent?.latest_charge;
  const revoked = s => charge(s)?.amount_refunded > 0 || charge(s)?.disputed === true;
  const validTotal = s => {
    const tax = s.total_details?.amount_tax;
    return s.amount_subtotal === 799 && Number.isSafeInteger(tax) && tax >= 0 &&
      s.total_details?.amount_discount === 0 && (s.total_details?.amount_shipping === 0 || s.total_details?.amount_shipping === null) &&
      (s.amount_total === 799 || s.amount_total === 799 + tax);
  };
  const paid = (s,id) => s.id===id && s.status==='complete' && s.mode==='payment' && s.payment_status==='paid' && s.livemode===live &&
    s.payment_link===link && s.currency==='usd' && validTotal(s) && s.line_items?.has_more===false &&
    s.line_items.data.length===1 && s.line_items.data[0].quantity===1 && s.line_items.data[0].amount_subtotal===799 &&
    s.line_items.data[0].price?.id===price && s.line_items.data[0].price?.product===product &&
    s.payment_intent?.status==='succeeded' && s.payment_intent.latest_charge?.paid===true &&
    s.payment_intent.latest_charge?.amount_refunded===0 && s.payment_intent.latest_charge?.disputed===false;
  return async request=>{
    try {
      if (request.method==='GET') {
        const url=new URL(request.url), id=url.searchParams.get('order'), exp=url.searchParams.get('expires')??'', sig=url.searchParams.get('signature')??'';
        if (!sessionId(id)||!/^\d{10}$/.test(exp)||+exp<now()||!await verify(await tk,`dpw-devotional:${id}:${exp}`,sig)) return fail('This download link is invalid or expired. Contact DPW for help.',403);
        if (!paid(await retrieve(id),id)) return fail('Download not available. Contact DPW for help.',403);
        return new Response(await readPdf(),{headers:{'Content-Type':'application/pdf','Content-Disposition':'attachment; filename="Delivered-from-Opinions.pdf"','Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'}});
      }
      if (request.method!=='POST') return fail('Method not allowed',405);
      const raw=await request.text(); if (raw.length>300000) return fail('Payload too large',413);
      const parts=(request.headers.get('Stripe-Signature')??'').split(',');
      const t=parts.find(x=>x.startsWith('t='))?.slice(2);
      if (!t || !/^\d{10}$/.test(t) || Math.abs(now()-+t)>300) return fail('Invalid signature',400);
      const signatures=await Promise.all(parts.filter(x=>x.startsWith('v1=')).map(async x=>verify(await wk,`${t}.${raw}`,x.slice(3))));
      if (!signatures.includes(true)) return fail('Invalid signature',400);
      let e; try{e=JSON.parse(raw)}catch{return fail('Invalid payload')};
      const es=e.data?.object;
      if (!EVENTS.has(e.type)||(e.account!==undefined&&e.account!==expectedAccount)||e.livemode!==live||es?.payment_link!==link||es.payment_status!=='paid'||!sessionId(es.id)) return new Response(null,{status:204});
      const s=await retrieve(es.id);
      if (revoked(s)) return new Response(null,{status:204});
      if (!paid(s,es.id)) return fail('Paid order requires review',503);
      const email=s.customer_details?.email;
      if (typeof email!=='string'||email.length>254||!/^\S+@\S+\.\S+$/.test(email)) return fail('Delivery requires review',503);
      const token=await claim(s.id);
      if (token.state==='sent') return new Response(null,{status:204});
      if (token.state!=='claimed') return fail('Delivery pending',503);
      try {
        const exp=String(Math.floor(new Date(token.first_claimed_at).getTime()/1000)+7*DAY);
        const signature=await sign(await tk,`dpw-devotional:${s.id}:${exp}`);
        const url=new URL(publicUrl);url.searchParams.set('order',s.id);url.searchParams.set('expires',exp);url.searchParams.set('signature',signature);
        await send(email,url.href,`dpw-devotional-${s.id}`);
        await done(s.id,token.lease_id);
      } catch (err) { await release(s.id,token.lease_id).catch(()=>{}); throw err; }
      return new Response(null,{status:204});
    } catch { return fail('Temporarily unavailable',503); }
  };
}

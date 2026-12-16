import {createClient} from "npm:@supabase/supabase-js@2";
import {devotional} from "./core.mjs";

function env(k: string): string {
  const v = Deno.env.get(k);
  if (!v) throw new Error("Missing " + k);
  return v;
}
const mode = env("DPW_BOOK_MODE");
if (!["sandbox","live"].includes(mode)) throw new Error("Invalid book mode");
const live = mode === "live";
const key = env("DPW_BOOK_STRIPE_KEY");
if (!key.startsWith(live ? "rk_live_" : "rk_test_")) throw new Error("Wrong key type or mode");
async function stripeGet(path: string, query?: URLSearchParams) {
  const endpoint = new URL("https://api.stripe.com" + path);
  if (query) endpoint.search = query.toString();
  const response = await fetch(endpoint, {headers:{Authorization:"Bearer " + key,
    "Stripe-Version":"2026-11-18.endive"},signal:AbortSignal.timeout(15000)});
  if (!response.ok) throw new Error("Stripe verification failed");
  return await response.json();
}
const expectedAccount = env("DPW_BOOK_STRIPE_ACCOUNT");
const account = await stripeGet("/v1/account");
if(account.id !== expectedAccount) throw new Error("Wrong Stripe account");
const sb = createClient(env("SUPABASE_URL"),env("SUPABASE_SERVICE_ROLE_KEY"),{auth:{persistSession:false}});
const from = env("DPW_BOOK_SENDER");
const replyTo = env("DPW_BOOK_REPLY_TO");
const resend = env("DPW_BOOK_RESEND_KEY");
async function rpc(name: string, args: Record<string,string>) {
  const {data,error}=await sb.rpc(name,args);if(error) throw new Error("Delivery ledger unavailable"); return data;
}
Deno.serve(devotional({
  secret:env("DPW_BOOK_DOWNLOAD_KEY"),webhookSecret:env("DPW_BOOK_STRIPE_WEBHOOK_SECRET"),
  live,link:env("DPW_BOOK_PAYMENT_LINK"),price:env("DPW_BOOK_PRICE"),product:env("DPW_BOOK_PRODUCT"),
  publicUrl:env("DPW_BOOK_PUBLIC_DOWNLOAD_URL"),
  retrieve:(id:string)=>stripeGet("/v1/checkout/sessions/"+encodeURIComponent(id), new URLSearchParams([["expand[]","line_items"],["expand[]","payment_intent.latest_charge"]])),
  claim:(id:string)=>rpc("dpw_devotional_claim",{p_order:id}),
  release:(id:string,lease:string)=>rpc("dpw_devotional_finish",{p_order:id,p_lease:lease,p_outcome:"retry"}),
  done:async(id:string,lease:string)=>{if(!await rpc("dpw_devotional_finish",{p_order:id,p_lease:lease,p_outcome:"sent"}))throw new Error("Delivery lease expired");},
  send:async(email:string,url:string,idempotency:string)=>{
    const r=await fetch("https://api.resend.com/emails",{method:"POST",headers:{
      "Authorization":"Bearer "+resend,"Content-Type":"application/json","Idempotency-Key":idempotency},
      body:JSON.stringify({from,to:[email],reply_to:replyTo,subject:"Your Delivered from Opinions download",
        text:`Thank you for purchasing Delivered from Opinions.\n\nDownload your PDF: ${url}\n\nYour link expires in seven days. If you need help, reply to this email.\n\nDear Pastor's Wife`}),
      signal:AbortSignal.timeout(15000)});
    if(!r.ok)throw new Error("Delivery email was not accepted");
    const result=await r.json();
    if(typeof result.id !== "string" || !result.id) throw new Error("Delivery acceptance was not confirmed");
  },
  readPdf:async()=>{const r=await sb.storage.from("dpw-devotional-private").download("delivered-from-opinions.pdf");if(r.error||!r.data)throw new Error("PDF unavailable");return r.data;}
}));

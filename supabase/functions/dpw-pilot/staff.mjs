export const view = String.raw`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>DPW Giving · Staff</title>
<style>
body{max-width:68rem;margin:auto;padding:1.2rem;font:1rem/1.5 system-ui;color:#372b31;background:#fffaf4}
h1,h2{font-family:Georgia,serif;color:#601938}
form,label{display:grid;gap:.5rem} form{max-width:32rem} input,textarea,button,select{padding:.7rem;font:inherit;border-radius:.5rem;border:1px solid #94617a}
button{color:white;background:#601938} section{overflow:auto}th,td{padding:.5rem;text-align:left;border-bottom:1px solid #ddd}table{border-collapse:collapse;width:100%}
</style>
<main hidden>
<h1>DPW Giving</h1>
<form id="report"><label>Reporting month (UTC)<input type="month" required name="month"></label><button>View report</button></form>
<p role="status" id="status"></p>
<div id="records" hidden>
<h2>Monthly report</h2><p id="totals"></p>
<h2>Partners</h2><label>Filter by name, email or tag <input type="search" id="filter"></label>
<section tabindex="0" aria-label="Partner records"><table id="partners"></table></section>
<h2>Payment history</h2>
<section tabindex="0" aria-label="Payment history"><table id="payments"></table></section>
<h2>Receipt preview</h2>
<form id="receipt"><label>Partner<select name="customer" required></select></label>
<label>Receipt period (YYYY-MM or annual YYYY)<input name="period" required pattern="[0-9]{4}(-[0-9]{2})?"></label>
<button>Review receipt</button></form>
<output id="receiptResult" style="white-space:pre-wrap"></output>
<h2>Preview a message</h2>
<form id="draft">
<label>Tag<select name="tag" required></select></label>
<label>Subject<input name="subject" required></label>
<label>Message<textarea name="text" rows="6" required></textarea></label>
<button>Preview recipients and message</button></form>
<output id="preview" style="white-space:pre-wrap"></output>
</div>
</main>
<script type="module">
 // Serve only behind the private Giving staff gateway. No session or data in this source.
 const $=id=>document.getElementById(id);
 const money=n=>n==null?'Needs review':(n/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
 async function request(path,form){
 const r=await fetch('/api/dpw/'+path,{method:'POST',headers:{'Content-Type':'application/json'},redirect:'error',cache:'no-store',body:JSON.stringify(Object.fromEntries(new FormData(form)))});
 if(!r.ok)throw Error();
 return r.json();
 }
 function table(id,columns,rows){
 const t=$(id);t.replaceChildren();
 for(const row of [columns,...rows]){
 const tr=t.insertRow();
 for(const value of row){
 const cell=document.createElement(row===columns?'th':'td');
 cell.textContent=value||'—';tr.append(cell);
 }
 }
 }
 async function load(){
 $('records').hidden=true;
 $('preview').textContent='';
 try{
 const {people,history,summary:s}=await request('admin',$('report'));
 document.querySelector('main').hidden=false;
 $('status').textContent='';
 $('totals').textContent='Paid '+money(s.paid)+' · Refunds '+money(s.refund)+' · Pending '+money(s.pending)+' · Failed '+money(s.failed)+' · Current commitments '+money(s.commitment)+' ('+s.unknownCommitments+' unknown)';
 const render=()=>{
 const list=people.filter(p=>[p.full_name,p.email,...p.tags].join(' ').toLowerCase().includes($('filter').value.toLowerCase()));
 table('partners',['Name','Email','Tags','Monthly','Receipts'],list.map(p=>[p.full_name,p.email,p.tags.join(', '),money(p.commitment),p.frequency]));
 table('payments',['When','Customer','Status','Amount','Invoice','Reference','Missing details'],history.filter(r=>!$('filter').value||list.some(p=>p.customer_id===r.customer_id)).map(r=>[r.occurred_at,r.customer_id,r.kind,money(r.cents),r.invoice,r.reference,r.missing.join(', ')]));
 };
 $('filter').oninput=render;render();
 $('receipt').elements.customer.replaceChildren(...people.map(p=>new Option(p.email||p.customer_id,p.customer_id)));
 $('draft').elements.tag.replaceChildren(...Array.from(new Set(people.flatMap(p=>p.tags)),tag=>new Option(tag,tag)));
 $('records').hidden=false;
 }catch{document.querySelector('main').hidden=true;document.body.replaceChildren('Staff sign-in required or report unavailable.')}
 }
 $('report').elements.month.value=new Date().toISOString().slice(0,7);
 $('report').onsubmit=e=>{e.preventDefault();load()};
 $('receipt').onsubmit=async e=>{
 e.preventDefault();
 try{
 const {drafts}=await request('receipt',$('receipt'));
 $('receiptResult').textContent=drafts[0]?.text||'Receipt held for verification.';
 }catch{$('receiptResult').textContent='Receipt unavailable. Check period and preference.'}
 };
 $('draft').oninput=()=>$('preview').textContent='';
 $('draft').onsubmit=async e=>{
 e.preventDefault();
 try{
 const r=await request('preview',$('draft'));
 $('preview').textContent=[r.sender,r.tag+' · '+r.recipientCount+' eligible',r.subject,r.text].join('\n');
 }catch{$('preview').textContent='Preview unavailable. Check consent and sender configuration.'}
 };
 load();
</script>
</html>
`;

// Stand-in Firebase for checking the list endpoint, purchase alerts and list scans.
const { test } = require('node:test');
const assert=require('assert');
const Module=require('module');const orig=Module._load;
const docs={};
const col=c=>(docs[c]=docs[c]||{});
const FV={increment:n=>({__op:'inc',n}),arrayUnion:(...v)=>({__op:'union',v}),arrayRemove:(...v)=>({__op:'remove',v}),delete:()=>({__op:'del'})};
function apply(cur,v){const o={...cur};for(const[k,x]of Object.entries(v)){const path=k.split('.');let t=o;for(const p of path.slice(0,-1)){t[p]={...(t[p]||{})};t=t[p]}const last=path[path.length-1];
  if(x&&x.__op==='inc')t[last]=(t[last]||0)+x.n;else if(x&&x.__op==='union')t[last]=[...new Set([...(t[last]||[]),...x.v])];else if(x&&x.__op==='remove')t[last]=(t[last]||[]).filter(y=>!x.v.includes(y));else if(x&&x.__op==='del')delete t[last];else t[last]=x}return o}
const snap=(c,id)=>({id,exists:!!col(c)[id],data:()=>col(c)[id],get:k=>col(c)[id]&&col(c)[id][k],ref:doc(c,id)});
function doc(c,id){return{id,async get(){return snap(c,id)},async set(v,o){col(c)[id]=o&&o.merge?apply(col(c)[id]||{},v):apply({},v)},async update(v){if(!col(c)[id])throw new Error('no doc');col(c)[id]=apply(col(c)[id],v)},async create(v){if(col(c)[id])throw new Error('exists');col(c)[id]=v},async delete(){delete col(c)[id]},collection:s=>collection(c+'/'+id+'/'+s)}}
function query(c,filters){return{where:(f,op,v)=>query(c,[...filters,[f,op,v]]),count:()=>({get:async()=>({data:()=>({count:match().length})})}),get:async()=>({docs:match().map(id=>snap(c,id)),size:match().length})};
  function match(){return Object.keys(col(c)).filter(id=>filters.every(([f,op,v])=>{const x=col(c)[id][f];return op==='=='?x===v:op==='>'?x>v:op==='array-contains'?(x||[]).includes(v):false}))}}
function collection(c){return{doc:id=>doc(c,id),...query(c,[]),add:async d=>{const id='a'+Object.keys(col(c)).length;col(c)[id]=d;return doc(c,id)}}}
const fs={collection,runTransaction:async fn=>fn({get:r=>r.get(),set:(r,v,o)=>r.set(v,o),update:(r,v)=>r.update(v)}),batch:()=>{const ops=[];return{delete:r=>ops.push(()=>r.delete()),commit:async()=>{for(const o of ops)await o()}}}};
const pushes=[];
const deleted=[];const admin={initializeApp(){},firestore:Object.assign(()=>fs,{FieldValue:FV}),auth:()=>({verifyIdToken:async t=>({uid:t,name:t==='uA'?'Alice Smith':undefined}),deleteUser:async u=>deleted.push(u)}),messaging:()=>({sendEachForMulticast:async m=>{pushes.push(m);return{responses:m.tokens.map(()=>({success:true}))}}})};
Module._load=function(r,...a){if(r==='firebase-admin')return admin;if(r==='firebase-functions/v2/https')return{onRequest:(o,h)=>h};if(r==='firebase-functions/v2/scheduler')return{onSchedule:(o,h)=>h};if(r==='firebase-functions/params')return{defineSecret:n=>({value:()=>n==='SERPAPI_KEY'?'K':'none'})};if(r==='firebase-functions/logger')return{info(){},warn:console.log,error:console.log};return orig.call(this,r,...a)};
let target=99;
global.fetch=async url=>({json:async()=>url.includes('immersive')?{product_results:{title:'Ninja Blender BL610',stores:[{name:'Target',extracted_price:target,link:'https://target.com/x'},{name:'Amazon.com',extracted_price:105,link:'https://amazon.com/x'}],variants:[{title:'Color',items:[{name:'Black'}]},{title:'Size',items:[{name:'M 10 / W 11.5',available:false}]}]}}:{shopping_results:[{title:'Ninja Blender BL610',source:'Target',extracted_price:target,immersive_product_page_token:'TK'}]}});
const fns=require(require('path').join(__dirname,'..','index.js'));
const res=()=>{const r={code:200,status(c){r.code=c;return r},json(b){r.body=b;return r}};return r};
const call=async(fn,uid,body)=>{const r=res();await fn({get:k=>k==='Authorization'&&uid?'Bearer '+uid:'',body,query:body||{}},r);return r};
test('gift lists, purchase alerts, account deletion, contact form', async()=>{
  // search returns only the Size picker
  let r=await call(fns.search,'uA',{q:'ninja blender'});
  assert.equal(r.code,200);assert.deepEqual(r.body.variants.map(g=>g.title),['Size']);
  // lists: create, limits, join, leave, rename, delete
  r=await call(fns.list,null,{action:'create'});assert.equal(r.code,401);
  r=await call(fns.list,'uA',{action:'create',name:'Family <b>Xmas</b>',me:''});assert.equal(r.code,200);
  const id=r.body.id,L=docs.lists[id];
  assert.equal(L.name,'Family bXmas/b');assert.deepEqual(L.members,['uA']);assert.equal(L.names.uA,'Alice Smith');assert.ok(L.code.length>8);
  for(let i=0;i<2;i++)await call(fns.list,'uA',{action:'create',name:'L'+i,me:'Al'});
  r=await call(fns.list,'uA',{action:'create',name:'too many',me:'Al'});assert.equal(r.code,400);
  r=await call(fns.list,'uB',{action:'join',id,code:'wrong',me:'Bob'});assert.equal(r.code,404);
  r=await call(fns.list,'uB',{action:'join',id,code:L.code,me:'Bob'});assert.equal(r.code,200);assert.equal(r.body.name,'Family bXmas/b');
  assert.deepEqual(docs.lists[id].members,['uA','uB']);assert.equal(docs.lists[id].names.uB,'Bob');
  r=await call(fns.list,'uB',{action:'join',id,code:L.code,me:'Bob'});assert.equal(docs.lists[id].members.length,2);
  r=await call(fns.list,'uB',{action:'rename',id,name:'x'});assert.equal(r.code,403);
  r=await call(fns.list,'uB',{action:'delete',id});assert.equal(r.code,403);
  r=await call(fns.list,'uC',{action:'leave',id});assert.equal(r.code,404);
  r=await call(fns.list,'uA',{action:'leave',id});assert.equal(r.code,400);
  r=await call(fns.list,'uA',{action:'rename',id,name:'Christmas 2026'});assert.equal(docs.lists[id].name,'Christmas 2026');
  r=await call(fns.list,'uC',{action:'join',id,code:L.code,me:'Cat'});
  r=await call(fns.list,'uC',{action:'leave',id});assert.equal(r.code,200);assert.deepEqual(docs.lists[id].members,['uA','uB']);assert.ok(!('uC' in docs.lists[id].names));
  // purchase watch through scanNow: bought at Target $99, Target drops to $79
  docs.users.uA={...docs.users.uA,scoutTokens:['TA'],scoutCount:1,scoutItems:[{id:'i1',title:'Ninja Blender',query:'ninja blender',token:'TK',deals:[{source:'Target',price:99}],history:[],start:99,fit:{g:'Men',size:'10'},bought:{store:'Target',paid:99,at:Date.now()-DAY(),until:Date.now()+10*DAY(),days:14}}]};
  target=79;
  // new price must not come from the 30-minute cache: clear it
  docs.searchCache={};
  r=await call(fns.scanNow,'uA');assert.equal(r.body.drops,1);
  const u=docs.users.uA;assert.equal(u.scoutAlerts[0].kind,'refund');assert.equal(u.scoutItems[0].bought.now,79);assert.equal(u.scoutItems[0].sizeOk,'out');
  const p=pushes.pop();assert.equal(p.notification.title,'Money back: Ninja Blender');
  // lists scan: item added by Bob at $99, Target drops to $79 -> both members alerted
  docs.lists[id].items=[{id:'g1',query:'ninja blender',token:'TK',title:'Ninja Blender',price:99,first:99,store:'Target',addedBy:'uB'}];
  docs.users.uB={scoutTokens:['TB']};docs.searchCache={};pushes.length=0;
  await fns.hourlyScan();
  assert.equal(docs.lists[id].items[0].price,79);assert.equal(docs.lists[id].items[0].drop,20);
  assert.equal(docs.users.uB.scoutAlerts[0].kind,'list');assert.equal(docs.users.uB.scoutUnread,1);
  const lp=pushes.find(x=>x.tokens[0]==='TB');assert.ok(lp);
  // a list with only its maker isn't checked on a schedule
  r=await call(fns.list,'uA',{action:'create',name:'Solo',me:'Al'});
  docs.lists[r.body.id]=docs.lists[r.body.id]||{};
  const solo=r.body.id;
  if(docs.lists[solo]){docs.lists[solo].items=[{id:'s1',query:'ninja blender',token:'TK',title:'Ninja',price:150,first:150,store:'Target',addedBy:'uA'}];target=70;docs.searchCache={};await fns.hourlyScan();assert.equal(docs.lists[solo].items[0].price,150);}
  // delete removes claims too
  docs[`lists/${id}/claims`]={g1:{by:'uA',forUid:'uB'}};
  r=await call(fns.list,'uA',{action:'delete',id});assert.equal(r.code,200);assert.ok(!docs.lists[id]);assert.equal(Object.keys(docs[`lists/${id}/claims`]).length,0);
  // delete account: owner of one list, member of another, has a share, feedback and a claim
  r=await call(fns.list,'uA',{action:'create',name:'Owned by B?',me:'A'});
  docs.lists.LB={name:'B list',owner:'uB',members:['uB','uA'],names:{uB:'Bob',uA:'Al'},items:[],code:'x'};
  docs.lists.LA={name:'A list',owner:'uA',members:['uA','uB'],names:{},items:[],code:'y'};
  docs['lists/LB/claims']={i1:{by:'uA',forUid:'uB'},i2:{by:'uC',forUid:'uB'}};docs['lists/LA/claims']={i9:{by:'uB',forUid:'uA'}};
  docs.shares={s1:{by:'uA'},s2:{by:'uB'}};docs.feedback={f1:{uid:'uA'},f2:{uid:'uB'}};
  r=await call(fns.account,'uA',{action:'delete'});assert.equal(r.code,400);
  r=await call(fns.account,'uA',{action:'delete',confirm:'DELETE'});assert.equal(r.code,200);
  assert.ok(!docs.users.uA);assert.ok(!docs.lists.LA);assert.equal(Object.keys(docs['lists/LA/claims']).length,0);
  assert.deepEqual(docs.lists.LB.members,['uB']);assert.ok(!('uA' in docs.lists.LB.names));assert.deepEqual(Object.keys(docs['lists/LB/claims']),['i2']);
  assert.deepEqual(Object.keys(docs.shares),['s2']);assert.deepEqual(Object.keys(docs.feedback),['f2']);assert.deepEqual(deleted,['uA']);
  // public contact form: needs an email when not signed in
  r=await call(fns.feedback,null,{text:'help please',kind:'support'});assert.equal(r.code,400);
  r=await call(fns.feedback,null,{text:'help please',kind:'support',contact:'a@b.co'});assert.equal(r.code,200);
  assert.ok(Object.values(docs.feedback).some(f=>f.email==='a@b.co'&&f.kind==='support'&&f.uid===''));
});
function DAY(){return 86400000}

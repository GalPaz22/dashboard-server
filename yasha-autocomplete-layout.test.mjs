import test from 'node:test';
import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {ObjectId} from 'mongodb';
import {createTenantSearch,manifest} from './tenants/yashas-wood/search.mjs';
import {createTenantRoutes} from './tenants/yashas-wood/index.mjs';
import {applyMerchantRanking} from './merchant-ranking.mjs';
import {applyPermanentRules,refreshPermanentRules} from './experiments-hook.mjs';

const response=()=>({headers:{},setHeader(k,v){this.headers[k]=v;},json(body){this.body=body;return this;}});

test('autocomplete shares saved exact-query order, catalog additions and exclusions before its limit',async()=>{
 const rows=Array.from({length:40},(_,i)=>({_id:new ObjectId(),id:i+1,name:'שרפרף '+(i+1),price:i+10,url:'https://example.test/'+i,image:'https://example.test/p.png',status:'publish',stockStatus:'instock'}));
 rows[38].hidden=true;rows[39].stockStatus='outofstock';
 const cards=rows.map(r=>({id:'wood:'+r.id,title:r.name,categories:[],tags:[],specifications:{}}));
 const organic=cards.slice(0,28);
 const edition={revision:11,profile:{},snapshot:{productCards:cards}},data=gzipSync(JSON.stringify(edition));
 const digest=createHash('sha256').update(data).digest('hex').slice(0,24);
 const moduleStore={findOne:async()=>({digest,parts:1,revision:11}),find:()=>({toArray:async()=>[{part:0,data}]})};
 const products={find:()=>({toArray:async()=>rows})};
 let patch={pinnedResults:[{query:'שרפרף',matchType:'exact',enabled:true,productIds:[29,30,2,39,40].map(n=>String(rows[n-1]._id))}],excludedProductIds:[1,3,4,5,6,7,8,9].map(n=>String(rows[n-1]._id))};
 const rules={find(query){
  assert.deepEqual(query,{dbName:'autocomplete-fixture',status:'active'});
  return {limit:()=>({toArray:async()=>[{_id:'rule',condition:{mode:'queryMatch',patterns:['שרפרף'],matchType:'exact'},patch}]})};
 }};
 const db={databaseName:'autocomplete-fixture',client:{db(name){
  assert.equal(name,'control_plane');return {collection(name){assert.equal(name,'rules');return rules;}};
 }},collection:name=>name==='products'?products:moduleStore};
 let suggestCalls=0,rankingCalls=0;
 const search=createTenantSearch({loadRows:async()=>rows,createRuntime:()=>({
  search:async()=>assert.fail('Autocomplete must not invoke full search'),
  suggest:async(query,{limit})=>{suggestCalls++;assert.equal(limit,50);return {matches:query==='zzzz'?[]:organic.slice(0,limit),total:organic.length};},
 })});
 const routes=createTenantRoutes({search,getDb:async name=>{assert.equal(name,manifest.dbName);return db;},onError:error=>{throw error;},merchandise:async(req,matches)=>{
  rankingCalls++;assert.equal(req.method,'GET');assert.equal(req.body,undefined);
  const store=await applyPermanentRules(req.store,req.query.query,db,null,new Date(),{record:false});
  return applyMerchantRanking({collection:products,matches,query:req.query.query,store});
 }});
 const store={apiKey:'autocomplete-key',dbName:manifest.dbName,semantix:{module:manifest.slug,enabled:true}};
 const get=async(query,limit=8,ownStore=store)=>{
  const res=response();let fallback=false;
  await routes.autocomplete({method:'GET',store:ownStore,query:{query,limit}},res,()=>{fallback=true;});
  return {res,fallback};
 };
 const first=await get('שרפרף');assert.equal(first.fallback,false);
 assert.deepEqual(first.res.body.map(p=>String(p.id).split(':').pop()),['29','30','2','10','11','12','13','14']);
 assert.ok(first.res.body.every(p=>p.suggestion===p.name&&p.source==='products'));
 assert.equal(first.res.body[0].url,rows[28].url);assert.equal(first.res.body[0].price,38);
 const short=await get('שרפרף',2);assert.deepEqual(short.res.body.map(p=>p.id),['29','30']);
 const wide=await get('שרפרף',24);assert.equal(wide.res.body.length,22);
 assert.ok(!wide.res.body.some(p=>patch.excludedProductIds.includes(p._id)));
 // Exact saved layouts do not leak into longer queries or unfinished prefixes.
 for(const query of ['שרפרף מתקפל','שרפ']){
  const other=await get(query);assert.deepEqual(other.res.body.slice(0,3).map(p=>p.id),['wood:1','wood:2','wood:3']);
 }
 // An edit is consumed by autocomplete through the same durable rule refresh.
 patch={pinnedResults:[{query:'שרפרף',matchType:'exact',productIds:[String(rows[29]._id),String(rows[28]._id)]}]};
 await refreshPermanentRules(db);assert.deepEqual((await get('שרפרף',2)).res.body.map(p=>p.id),['30','29']);
 // Removing all suggestions must not fall through to legacy and reintroduce them.
 patch={excludedProductIds:rows.map(r=>String(r._id))};await refreshPermanentRules(db);
 const empty=await get('שרפרף');assert.deepEqual(empty.res.body,[]);assert.equal(empty.fallback,false);
 // Unhandled empty queries and foreign stores keep the existing route behavior.
 assert.equal((await get('zzzz')).fallback,true);
 const before=suggestCalls;assert.equal((await get('שרפרף',8,{dbName:'foreign'})).fallback,true);assert.equal(suggestCalls,before);
 assert.equal(rankingCalls,suggestCalls);
});

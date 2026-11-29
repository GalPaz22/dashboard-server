import test from 'node:test';
import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {ObjectId} from 'mongodb';
import {createTenantSearch,manifest} from './tenants/yashas-wood/search.mjs';
import {createTenantRoutes} from './tenants/yashas-wood/index.mjs';
import {applyPermanentRules} from './experiments-hook.mjs';
import {applyMerchantRanking} from './merchant-ranking.mjs';

const response=()=>({headers:{},setHeader(k,v){this.headers[k]=v;},status(code){this.code=code;return this;},json(body){this.body=body;return this;}});
test('Yasha applies durable dashboard ordering, additions and exclusions before pagination without Redis',async()=>{
 const rows=Array.from({length:7},(_,i)=>({_id:new ObjectId(),id:i+1,name:'שרפרף '+(i+1),status:'publish',stockStatus:'instock'}));
 rows[5].hidden=true;rows[6].stockStatus='outofstock';
 const allCards=rows.map(r=>({id:'wood:'+r.id,title:r.name,categories:[],tags:[],specifications:{}})),cards=allCards.slice(0,4);
 const edition={revision:11,profile:{},snapshot:{productCards:allCards}},data=gzipSync(JSON.stringify(edition)),digest=createHash('sha256').update(data).digest('hex').slice(0,24);
 const moduleStore={findOne:async()=>({digest,parts:1,revision:11}),find:()=>({toArray:async()=>[{part:0,data}]})};
 const documents=new Map(),sessions={createIndex:async()=>{},insertMany:async ds=>{for(const d of ds)documents.set(d._id,structuredClone(d));},findOne:async q=>documents.get(q._id)};
 const products={find:()=>({toArray:async()=>rows})};let reads=0,patch={pinnedResults:[{query:'שרפרף',matchType:'exact',enabled:true,productIds:[String(rows[4]._id),String(rows[1]._id),String(rows[5]._id),String(rows[6]._id)]}],excludedProductIds:[String(rows[0]._id)]};
 const rules={find(q,options){
  assert.deepEqual(q,{dbName:'yasha-fixture',status:'active'});assert.equal(options.maxTimeMS,3000);
  return {limit:()=>({toArray:async()=>{reads++;return [{_id:'rule',condition:{mode:'queryMatch',patterns:['שרפרף'],matchType:'exact'},patch}];}})};
 }};
 const tenantDb={databaseName:'yasha-fixture',client:{db(name){
  assert.equal(name,'control_plane');return {collection(name){assert.equal(name,'rules');return rules;}};
 }},collection:name=>name==='products'?products:name==='semantix_module'?moduleStore:sessions};
 let merchCalls=0;const search=createTenantSearch({loadRows:async()=>rows,createRuntime:()=>({search:async()=>({matches:cards,total:cards.length,nextCursor:null,metadata:{}})})});
 const routes=createTenantRoutes({search,getDb:async()=>tenantDb,onError:error=>{throw error;},merchandise:async(req,matches)=>{merchCalls++;const store=await applyPermanentRules(req.store,req.body.query,tenantDb,null,new Date(),{record:false});return applyMerchantRanking({collection:products,matches,query:req.body.query,store});}});
 const store={apiKey:'storefront-key',dbName:manifest.dbName,semantix:{module:manifest.slug,enabled:true}};
 const first=response();await routes.search({store,body:{query:'שרפרף',modern:true,limit:2}},first,()=>assert.fail('legacy fallback'));
 assert.deepEqual(first.body.products.map(p=>String(p.id).split(':').pop()),['5','2']);assert.equal(first.body.total,4);assert.ok(first.body.pagination.hasMore);
 patch={};const rest=response();await routes.loadMore({store,query:{token:first.body.pagination.nextToken,limit:10}},rest,()=>assert.fail());
 assert.deepEqual(rest.body.products.map(p=>p.id),['wood:3','wood:4']);assert.equal(merchCalls,1);assert.equal(reads,1);
 const other=response();await routes.search({store:{...store,apiKey:'dashboard-sibling'},body:{query:'שרפרף מתקפל',modern:true,limit:10}},other,()=>assert.fail());
 assert.deepEqual(other.body.products.map(p=>p.id),cards.map(p=>p.id));assert.equal(reads,1,'durable reads are cached by store, shared by sibling keys');
});

test('durable rules refresh after 15 seconds, including edits, reset and an expired Redis key',async()=>{
 const originalNow=Date.now;let clock=100000,active=true,reads=0;Date.now=()=>clock;
 const db={databaseName:'refresh-fixture',client:{db:()=>({collection:()=>({find:()=>({limit:()=>({toArray:async()=>{reads++;return active?[{_id:'rule',condition:{mode:'queryMatch',patterns:['סולם'],matchType:'exact'},patch:{excludedProductIds:['excluded']}}]:[];}})})})})}};
 try{const store={apiKey:'fixture'};const apply=()=>applyPermanentRules(store,'סולם',db,{get:async()=>null},new Date(),{record:false});
  assert.deepEqual((await apply()).excludedProductIds,['excluded']);active=false;assert.deepEqual((await apply()).excludedProductIds,['excluded']);clock+=15001;assert.equal((await apply()).excludedProductIds,undefined);assert.equal(reads,2);
 }finally{Date.now=originalNow;}
});

test('Mongo rule outages fall back to the published Redis rules',async()=>{
 const db={databaseName:'outage-fixture',client:{db(){throw Error('offline');}}};
 const rule={id:'published',condition:{mode:'queryMatch',patterns:['טופר'],matchType:'exact'},patch:{excludedProductIds:['cached']}};
 const store=await applyPermanentRules({apiKey:'outage-fixture'},'טופר',db,{get:async()=>JSON.stringify([rule])},new Date(),{record:false});
 assert.deepEqual(store.excludedProductIds,['cached']);
});

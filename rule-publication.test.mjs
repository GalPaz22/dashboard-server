import test from 'node:test';
import assert from 'node:assert/strict';
import {publishStoreRules,mountRulePublication} from './rule-publication.mjs';
import {applyPermanentRules} from './experiments-hook.mjs';
test('dashboard save publication refreshes durable rules immediately and stays scoped to the authenticated store',async()=>{
 let patch={excludedProductIds:['first']};const reads=[];
 const rules={find(query){
  reads.push(query);return {limit:()=>({toArray:async()=>[{_id:'rule',condition:{mode:'queryMatch',patterns:['סולם'],matchType:'exact'},patch}]})};
 }};
 const db={databaseName:'publication-fixture',client:{db(name){
  assert.equal(name,'control_plane');return {collection(name){assert.equal(name,'rules');return rules;}};
 }}};
 const client={db(name){assert.equal(name,'publication-fixture');return db;}},store={dbName:'publication-fixture',apiKey:'store-key'};
 const first=await publishStoreRules({store,client});assert.equal(first.mode,'search-mongo');assert.equal(first.propagationSeconds,15);assert.match(first.revision,/^[a-f\d]{64}$/);
 assert.deepEqual((await applyPermanentRules(store,'סולם',db,null,new Date(),{record:false})).excludedProductIds,['first']);
 patch={excludedProductIds:['edited']};const next=await publishStoreRules({store,client});assert.notEqual(next.revision,first.revision);
 assert.deepEqual((await applyPermanentRules({...store,apiKey:'sibling'},'סולם',db,null,new Date(),{record:false})).excludedProductIds,['edited']);
 assert.ok(reads.every(q=>q.dbName==='publication-fixture'&&q.status==='active'));
 await assert.rejects(publishStoreRules({store:{apiKey:'missing-store'},client}),e=>e.status===401);
});
test('publication endpoints ignore browser patches and return an error rather than a false success on storage failure',async()=>{
 const handlers={};mountRulePublication({get:(path,fn)=>handlers.GET=fn,post:(path,fn)=>handlers.POST=fn},{getClient:async()=>{throw Error('offline');}});
 for(const method of ['GET','POST']){const res={status(code){this.code=code;return this;},json(body){this.body=body;}};await handlers[method]({store:{dbName:'own',apiKey:'key'},body:{dbName:'foreign',patch:{}}},res);assert.equal(res.code,503);assert.equal(res.body.published,undefined);}
});

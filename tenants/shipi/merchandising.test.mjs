import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createTenantRoutes,shipiStore,FALLBACK_QUERY} from './index.mjs';
import {applyMerchantRanking} from '../../merchant-ranking.mjs';

const rows=[{_id:'a'.repeat(24),id:1,name:'one',boost:1,stockStatus:'instock'},{_id:'b'.repeat(24),id:2,name:'two',stockStatus:'instock'},{_id:'c'.repeat(24),id:3,name:'three',stockStatus:'instock'}];
const collection={find:()=>({toArray:async()=>rows})};
const merchandise=(req,matches)=>applyMerchantRanking({collection,matches,query:req.body.query,store:req.store});
const res=()=>{const r={headers:{},setHeader(k,v){r.headers[k]=v;},json(b){r.body=b;return r;},status(c){r.code=c;return r;}};return r;};
const req=(body)=>({body,method:'POST',query:{},get:()=>undefined,store:{dbName:'shipi',semantix:{module:'shipi',enabled:true},pinnedResults:[{query:'פין',productIds:['c'.repeat(24)]}]}});

test('Shipi search: dashboard pins apply, engine order kept despite row boost, fallback reads the נייד arrangement',async()=>{
 const seen=[];
 const search=async({request})=>{seen.push(request);
  const organic=[{id:'shipi:2',name:'two'},{id:'shipi:1',name:'one'}];
  return {matches:request.merchandise?await request.merchandise(organic):organic,metadata:{}};};
 const routes=createTenantRoutes({search,merchandise,getDb:async()=>({collection:()=>collection})});
 const r=res();await routes.search(req({query:'פין'}),r,()=>assert.fail('fell through'));
 assert.deepEqual(r.body.map(p=>p.id),['3','shipi:2','shipi:1']);
 assert.equal(seen[0].fallbackQuery,FALLBACK_QUERY);assert.equal(typeof seen[0].fallback,'function');
 const cursor=res();await routes.search(req({cursor:'x'}),cursor,()=>{});assert.equal(seen[1].merchandise,undefined);
});

test('shipiStore neutralizes row boost but keeps a boost experiment',()=>{
 assert.equal(shipiStore({}).experimentBoosts.anything,0);
 assert.deepEqual(shipiStore({experimentBoosts:{x:5}}).experimentBoosts,{x:5});
});

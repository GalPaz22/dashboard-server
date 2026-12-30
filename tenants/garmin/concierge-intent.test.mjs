import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {garminTurnIntent, isGarminWatch, corrected170, allowsGarminProduct} from './concierge-intent.mjs';
import {searchCatalog, presentProducts, runAgent} from '../../concierge.mjs';
import {correctSheet} from './spec-corrections.mjs';
const rows = JSON.parse(readFileSync(new URL('./fixtures/concierge-watch.json',import.meta.url)));
const question = 'איזה שעון ריצה עם GPS יש עד 1500 שקל?';
const bad = rows.filter(p=>!isGarminWatch(p));
const find = filter => {
 let kept = rows;
 if (filter.name?.$regex) kept=kept.filter(p=>filter.name.$regex.test(p.name));
 if (filter.$or) {const ids=filter.$or.map(x=>x.id).filter(x=>x!==undefined).map(String); if(ids.length)kept=kept.filter(p=>ids.includes(String(p.id)));}
 return {limit(){return this},sort(){return this},toArray:async()=>kept};
};
const ctx = message => ({store:{dbName:'garmin'},message,deps:{getMongoClient:async()=>({db:()=>({collection:()=>({find,aggregate:()=>({toArray:async()=>bad})})})}), getQueryEmbedding:async()=>null}});
test('a watch request is inherited only by follow-ups and explicit accessories override it',()=>{
 const first=garminTurnIntent(ctx(question)); assert.equal(first.budget,1500);
 for(const q of ['מטען לשעון Forerunner 165','רצועה לשעון Fenix 8']) assert.equal(garminTurnIntent(ctx(q)),null);
 assert.equal(garminTurnIntent(ctx('מבין הדגמים שהצעת איזה הכי זול ומה המחיר שלו?'),[{role:'user',parts:[{text:`<shopper_message>${question}</shopper_message>`}]}]).budget,1500);
 assert.equal(garminTurnIntent({...ctx(question),store:{dbName:'other'}}),null);
});
test('real watch names survive and real accessory names are rejected, including bands naming a watch',()=>{
 assert.ok(bad.length); for(const p of bad) assert.equal(allowsGarminProduct(p,garminTurnIntent(ctx(question))),false,p.name);
 assert.equal(isGarminWatch({name:'Instinct 3 Solar | 50mm Black with Charcoal Band'}),true);
 assert.equal(isGarminWatch({name:'QuickFit 22 Watch Bands for fēnix 8'}),false);
});
test('retrieval recovers watches from an accessory-only pool; cards independently validate kind and budget',async()=>{
 const c=ctx(question);const found=await searchCatalog({query:'GPS',price_max:1500,plain:true},c);
 assert.ok(found.products.length);assert.ok(found.products.every(p=>isGarminWatch(p)&&p.price<=1500));
 const presented=await presentProducts({product_ids:rows.map(p=>String(p.id))},c);
 assert.ok(presented.products.length);assert.ok(presented.products.every(p=>isGarminWatch(p)&&p.price<=1500));
 const accessory=await presentProducts({product_ids:bad.map(p=>String(p.id))},ctx('מטען ורצועה לשעון'));
 assert.equal(accessory.products.length,bad.length);
});
test('provider failure streams only validated watches and preserves names and prices for the next turn',async()=>{
 const messages=[{role:'user',parts:[{text:question}]}], events=[];
 const result=await runAgent({messages,ctx:ctx(question),onEvent:e=>events.push(e),modelClient:{models:{generateContentStream:async()=>{throw Error('provider unavailable')}}}});
 assert.equal(result.stopped,'max_rounds_fallback');
 const products=events.filter(e=>e.tool==='present_products').flatMap(e=>e.products||[]);
 assert.ok(products.length); assert.ok(products.every(p=>isGarminWatch(p)&&p.price<=1500));
 assert.ok(messages.some(m=>m.role==='model'&&m.parts[0].text.includes(String(products[0].price))));
 assert.equal(events.at(-1).type,'done');
});
test('Forerunner 170 category and copied attributes never establish integrated triathlon support',()=>{
 const p=corrected170({name:'Forerunner®170 Music',categories:[{name:'שעוני טריאתלון'},{name:'שעוני ריצה'}],category:['שעוני טריאתלון'],description:'GPS. מצב טריאתלון משולב.'});
 assert.equal(p.categories.length,1);assert.deepEqual(p.category,[]);assert.match(p.description,/אינו מאומת/);
 const corrected=correctSheet({...p,attributes:[{name:'מולטי ספורט',options:['כן']},{name:'חיי סוללה',options:['10 ימים']}]});
 assert.equal(corrected.attributes.length,1); assert.match(corrected.specNote,/אינו מאומת/);
});
test('exhausted research rounds cannot fall back to prefetched accessories; other tenants keep error handling',async()=>{
 const c=ctx(question);c.shown=new Map(bad.map(p=>[String(p.id),{product_id:String(p.id),name:p.name,price:p.price}]));
 const events=[];
 const client={models:{generateContentStream:async()=> (async function*(){yield {candidates:[{content:{parts:[{functionCall:{name:'search_catalog',args:{query:'GPS',plain:true}}}]}}]}})()}};
 const result=await runAgent({messages:[{role:'user',parts:[{text:question}]}],ctx:c,onEvent:e=>events.push(e),modelClient:client});
 assert.equal(result.stopped,'max_rounds_fallback');
 const cards=events.filter(e=>e.tool==='present_products').flatMap(e=>e.products||[]);
 assert.ok(cards.length);assert.ok(cards.every(p=>isGarminWatch(p)&&p.price<=1500));
 await assert.rejects(runAgent({messages:[],ctx:{store:{dbName:'other'}},onEvent:()=>{},modelClient:{models:{generateContentStream:async()=>{throw Error('provider unavailable')}}}}),/provider unavailable/);
});

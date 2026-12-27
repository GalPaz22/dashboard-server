import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeLive,renamed} from './search.mjs';
import {shopperQuery} from './query.mjs';

const profile={badgeCandidates:{},productTypes:{},typeFrom:'title',colors:{},finishes:{}};
const row=(id,name)=>({id,name,url:'https://example.test/'+id,price:10,stockStatus:'instock',status:'publish',categories:['תאורה']});
const card=(id,title)=>({id:String(id),title,price:9,description:'ישן',tags:['sxguard0x'],specifications:{shipiSearch:{tags:['sxguard0x']},shipiCanonicalTitle:title,אורך:'2'}});

test('a product the store renamed is searched by its current name and tagged again',()=>{
 const [p]=mergeLive([card(1,'רינג לייט מקצועי 45')],[row(1,'רינג לייט 45 | Miracase MSSL18')],profile,'t');
 assert.equal(p.title,'רינג לייט 45 | Miracase MSSL18');assert.equal(p.id,'1');assert.equal(p.price,10);
 assert.equal(p.specifications.shipiSearch,undefined);assert.equal(p.specifications.shipiCanonicalTitle,undefined);
 assert.equal(p.specifications.אורך,'2');assert.equal(p.description,'ישן');assert.ok(!p.tags.includes('sxguard0x'));
});
test('punctuation alone, or a row without a name, keeps the enriched card',()=>{
 const c=card(1,'כבל 2"  | HOCO');assert.equal(renamed(c,'כבל 2″ – hoco'),false);assert.equal(renamed(c,''),false);
 const [p]=mergeLive([c],[row(1,'כבל 2″ – hoco')],profile,'t');assert.equal(p.title,c.title);assert.ok(p.specifications.shipiSearch);
});
test('shopper wordings',()=>{
 const products=[{title:'כיסוי לגלקסי A57'},{title:'מתאם Yesido CA114'}],q=x=>shopperQuery(x,products);
 assert.equal(q('כיסוי ל17 air'),'כיסוי לאייפון אייר');
 assert.equal(q('כיסוי לאפל 18 פרו'),'כיסוי לאייפון 18 פרו');
 assert.equal(q('24 אולטרה'),'גלקסי S24 אולטרה');
 assert.equal(q('Smart tag'),'smarttag2');
 assert.equal(q('ש57'),'a57');assert.equal(q('בש114'),'ca114');
 for(const same of ['ל18','ש99','apple watch 11','כיסוי s24 ultra','s 25 ultra','מגן אס 26 אולטרה','מקבוק אייר 13','אייפון 17 פרו','טאב s9 ultra','ipad air 11','a57'])assert.equal(q(same),same);
});
test('"אייפון 17 אייר" products belong to the iPhone Air model too',()=>{
 const c=card(1,'מגן לאייפון 17 אייר');c.specifications.shipiSearch={models:['iphone17air'],tags:['sxguard0modeliphone17air']};
 const [p]=mergeLive([c],[row(1,'מגן לאייפון 17 אייר')],profile,'t');
 assert.ok(p.tags.includes('sxguard0modeliphoneair'));assert.deepEqual(p.specifications.shipiSearch.models,['iphone17air','iphoneair']);
});

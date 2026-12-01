import test from 'node:test';
import assert from 'node:assert/strict';
import {canonicalQuery,titleWords} from './query-words.mjs';
import {byRelevance,orderForShoppers} from './shopper-order.mjs';
import {guardGarminSearch} from './search-guard.mjs';

const p=(id,title,extra={})=>({id,tenantId:'t',title,description:'',specifications:{},categories:[],tags:[],colors:[],finishes:[],sku:'',price:100,stockStatus:'instock',hidden:false,status:'ACTIVE',...extra});
const ids=list=>list.map(x=>x.id);

test('a search is read in the catalog spelling of the series', () => {
  assert.equal(canonicalQuery('פניקס 6'),'fenix 6');
  assert.equal(canonicalQuery('phenix 8'),'fenix 8');
  assert.equal(canonicalQuery('גרמין פניקס 8'),'fenix 8');
  assert.equal(canonicalQuery('אינדורו'),'enduro');
  assert.equal(canonicalQuery('forerunner55'),'forerunner 55');
  assert.equal(canonicalQuery('hrm600'),'hrm 600');
  assert.equal(canonicalQuery('vivo active 5'),'vivoactive 5');
  assert.equal(canonicalQuery('for runner'),'forerunner');
  assert.equal(canonicalQuery('הפניקס'),'fenix');
  assert.equal(canonicalQuery('גרמין נשים'),'נשים');
  // The brand alone stays: it is the whole search.
  assert.equal(canonicalQuery('garmin'),'garmin');
  assert.deepEqual(titleWords('מגן סיליקון למחשבון רכיבה Garmin Edge540'),['מגן','סיליקון','למחשבון','רכיבה','garmin','edge','540']);
});

test('the series the shopper named comes before a boosted product of another series', () => {
  // The merchant boost put fēnix 8 Pro first for "edge".
  const list=[p('fx','fēnix® 8 Pro – 47 mm, AMOLED Sapphire, Titanium'),p('e1','מחשבון רכיבה - Edge® 1050'),p('cov','מגן סיליקון למחשבון רכיבה Garmin Edge540')];
  assert.deepEqual(ids(byRelevance(list,{query:'edge'})),['e1','cov','fx']);
  assert.deepEqual(ids(byRelevance([p('fr','Forerunner 165 | 43mm'),p('e','Edge® 1060')],{query:'1060'})),['e','fr']);
});

test('more of the shopper words in the title wins, and the watch comes before its bands', () => {
  const list=[p('f8','fēnix® 8 Pro – 47 mm, AMOLED Sapphire'),p('f9','fēnix® 9 Pro | 47mm Carbon Gray DLC Titanium')];
  assert.deepEqual(ids(byRelevance(list,{query:'fenix 9 pro 47'})),['f9','f8']);
  const epix=[p('band','רצועה 22 מ"מ לסדרת Fenix 5/6/7, EPIX Series'),p('watch','שעון ספורט epix™ Pro (Gen 2) – Sapphire Edition | 51mm')];
  assert.deepEqual(ids(byRelevance(epix,{query:'epix'})),['watch','band']);
  // Asking for a band keeps bands where the engine put them.
  assert.deepEqual(ids(byRelevance(epix,{query:'רצועה epix'})),['band','watch']);
  // A heart-rate strap is a product, not a watch accessory.
  assert.deepEqual(ids(byRelevance([p('hrm','רצועת דופק HRM-600™ M-XL'),p('v','Varia Vue 600 לומנס')],{query:'600'})),['hrm','v']);
});

test('a sale lifts a product only among equally relevant ones', () => {
  const sale=x=>x.onSale===true;
  const list=[p('band','רצועה 22 מ"מ לסדרת Fenix 5/6/7, EPIX Series',{onSale:true}),p('watch','שעון ספורט epix™ Pro (Gen 2)')];
  assert.deepEqual(ids(orderForShoppers(list,{query:'epix',isOnSale:sale})),['watch','band']);
  const two=[p('a','Edge® 540'),p('b','Edge® 1050',{onSale:true})];
  assert.deepEqual(ids(orderForShoppers(two,{query:'edge',isOnSale:sale})),['b','a']);
});

test('the guard sends the engine the catalog spelling and keeps an exact title as typed', async () => {
  const products=[p('f','שעון ספורט fēnix® 8 – 47mm AMOLED')],asked=[];
  const engine=async(q)=>{asked.push(q??null);return {status:'matched',matches:products,total:1,metadata:{}};};
  await guardGarminSearch({query:'פניקס 8',products,profile:{},engine});
  await guardGarminSearch({query:'שעון ספורט fēnix® 8 – 47mm AMOLED',products,profile:{},engine});
  assert.deepEqual(asked,['fenix 8',null]);
});

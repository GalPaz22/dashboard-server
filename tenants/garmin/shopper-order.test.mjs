import test from 'node:test';
import assert from 'node:assert/strict';
import {orderForShoppers,soldOutAfterSiblings,buyableSaleFirst,isBroadWatchQuery,bestSellerPicks} from './shopper-order.mjs';
import {guardGarminSearch} from './search-guard.mjs';

const p=(id,title,extra={})=>({id,tenantId:'t',title,description:'',specifications:{},categories:[],tags:[],colors:[],finishes:[],sku:'',price:100,stockStatus:'instock',hidden:false,...extra});
const oos={stockStatus:'outofstock'};
const ids=list=>list.map(x=>x.id);
const onSale=x=>x.onSale===true;

test('a sold-out colour goes right after the last in-stock colour of the same model', () => {
  const list=[p('amp','Forerunner® 970 – Black/Amp Yellow| 47mm',oos),p('gray','Forerunner® 970 – French Gray/Indigo| 47mm'),
    p('white','Forerunner® 970 – Whitestone/Amp Yellow| 47mm'),p('varia','Varia™ RearVue 820')];
  assert.deepEqual(ids(soldOutAfterSiblings(list)),['gray','white','amp','varia']);
});

test('a sold-out model with nothing of it in stock keeps its place', () => {
  const list=[p('e4','Enduro™ 4 | 51mm Titanium',oos),p('band','QuickFit® 26 Watch Bands Moss Silicone')];
  assert.deepEqual(ids(soldOutAfterSiblings(list)),['e4','band']);
});

test('bands, NeuroBrave plans and watches are never siblings of each other', () => {
  const list=[p('w','שעון ספורט fēnix® 8 – 47mm AMOLED',oos),p('plan','תוכנית טיפולים של חברת NeuroBrave - fēnix® 8 | 47mm'),
    p('w2','שעון ספורט fēnix® 8 – 51mm AMOLED Black Band')];
  assert.deepEqual(ids(soldOutAfterSiblings(list)),['plan','w2','w']);
  assert.deepEqual(ids(soldOutAfterSiblings(list.slice(0,2))),['w','plan']);
});

test('only sale products that can be bought jump ahead', () => {
  const list=[p('a','A'),p('b','B',{onSale:true,...oos}),p('c','C',{onSale:true})];
  assert.deepEqual(ids(buyableSaleFirst(list,onSale)),['c','a','b']);
});

test('broad watch searches open with one in-stock watch per best-selling model', () => {
  assert.ok(isBroadWatchQuery('שעון ספורט')&&isBroadWatchQuery(' שעון  חכם ')&&!isBroadWatchQuery('שעון ספורט לנשים'));
  assert.ok(isBroadWatchQuery('גרמין')&&isBroadWatchQuery('Garmin')&&!isBroadWatchQuery('גרמין פניקס 8'));
  const list=[p('tx','שעון ספורט tactix® 8 - AMOLED Edition | 51mm'),p('v5','שעון ספורט - vívoactive® 5'),
    p('it','שעון ספורט חכם - Instinct® 3 Tactical Edition Amoled | 50mm Black with Black Band'),
    p('it2','Instinct® 3 Tactical Edition Solar | 45mm Black',oos),p('v5b','שעון ספורט - vívoactive® 5 לבן')];
  assert.deepEqual(ids(orderForShoppers(list,{query:'שעון ספורט',isOnSale:onSale})),['it','v5','tx','it2','v5b']);
  assert.deepEqual(ids(orderForShoppers(list,{query:'tactix',isOnSale:onSale})),['tx','v5','it','it2','v5b']);
  assert.deepEqual(ids(bestSellerPicks(list)),['it','v5']);
});

const catalog=[p('x1','Venu®  X1 Black'),p('x1b','Venu® X1 Band 22mm רצועה'),p('lily','Lily 2 Active - כסוף סגול'),p('lilyg','Lily 2 Active - ירוק',oos),
  p('hrm','רצועת דופק HRM-600™ M-XL',{categories:['רצועות דופק גרמין']}),p('fr','Forerunner 165 Music | 43mm'),p('amp','JL Audio® JD מגבר')];
const profile={pipeline:{outOfStock:'show'},publishedStatuses:['publish']};
const never=async()=>{throw Error('the engine must not run');};
const ask=(query,engine=never)=>guardGarminSearch({query,products:catalog,profile,engine});

test('words the store answers itself never wait for the model', async () => {
  for (const q of ['מגן מסך','מגן זכוכית לשעון','screen protector']) { const r=await ask(q); assert.equal(r.total,0); assert.match(r.message,/חנויות הרשת/); }
  assert.match((await ask('neurobrave')).message,/product-category\/neurobrave/);
  assert.equal((await ask('אוזניות')).total,0);
  assert.equal((await ask('אוזניות לשחייה')).total,0);
  assert.deepEqual(ids((await ask('שעון מרובע')).matches),['x1']);
  for (const q of ['lily 2 classic','קלאסיק לילי','vivomove','Vivomove luxe']) assert.deepEqual(ids((await ask(q)).matches),['lily','lilyg']);
  for (const q of ['hrm pro plus','HRM-Pro','hrm dual']) assert.deepEqual(ids((await ask(q)).matches),['hrm']);
});

test('a broad watch search adds the best sellers the engine did not return', async () => {
  const r=await ask('שעון ספורט',async()=>({status:'matched',matches:[catalog[0]],total:1,metadata:{phase:'lexical'}}));
  assert.deepEqual(ids(r.matches),['x1','fr','lily']);
  const plain=await ask('מגבר',async()=>({status:'matched',matches:[catalog[6]],total:1,metadata:{}}));
  assert.deepEqual(ids(plain.matches),['amp']);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {guardGarminSearch,guardGarminSuggest} from './search-guard.mjs';
import {isWomenWatchQuery,orderForShoppers,fewPerModel} from './shopper-order.mjs';
import {withSaleFromPrice,withLivePrices} from '../garmin-semantix/search.mjs';

const p=(id,title,extra={})=>({id,tenantId:'t',title,description:'',specifications:{},categories:[],tags:[],colors:[],finishes:[],sku:'',price:100,stockStatus:'instock',hidden:false,...extra});
const profile={pipeline:{outOfStock:'show'},publishedStatuses:['publish']};
const ids=list=>list.map(x=>x.id);
const WOMEN=['שעונים חכמים לנשים'];
const products=[
 p('fr265','Forerunner® 265 | Black Bezel with Whitestone Case'),
 p('va6','שעון ספורט - vívoactive® 6 שחור',{categories:WOMEN}),
 p('venu3s','Venu® 3S | 41mm Soft Gold',{categories:WOMEN}),
 p('lilyOut','Lily 2 Active - ירוק',{stockStatus:'outofstock'}),
 p('lily','Lily 2 Active - כסוף סגול'),
 p('lilyBand','Lily® Bands (14 mm)'),
 p('enduro','שעון ספורט Enduro™ 3'),
 p('edge','Edge® 130 Plus MTB Bundle'),
 p('cirqa1','צמיד בריאות Cirqa™, צבע: שחור'),
 p('cirqa2','צמיד בריאות Cirqa™, צבע: אפור'),
 p('citron','Venu® 4 (45mm) - Citron'),
 p('f7','שעון ספורט fēnix® 7 Pro – Sapphire Solar Edition | 47mm',{stockStatus:'outofstock'}),
 p('f7band','רצועה 22 מ"מ לסדרת Fenix 5/6/7, EPIX Series'),
 p('index','INDEX™ S2, Black Scale',{stockStatus:'outofstock'}),
];
const engine=list=>async()=>({status:'matched',matches:list,total:list.length,metadata:{phase:'lexical'}});

test('women watch searches are recognised, running or strap searches are not', () => {
  for (const q of ['נשים','שעון נשים','שעון לנשים','שעון חכם לנשים','שעוני נשים','women watch','שעון ספורט עדין ונשי']) assert.equal(isWomenWatchQuery(q),true,q);
  for (const q of ['שעון ריצה לנשים','רצועת דופק לנשים','זהב נשים','שעון','lily']) assert.equal(isWomenWatchQuery(q),false,q);
});

test('a women watch search opens with the Lily 2 Active, then the women category', async () => {
  const r=await guardGarminSearch({query:'שעון נשים',products,profile,engine:engine([products[0]])});
  assert.deepEqual(ids(r.matches).slice(0,4),['lily','lilyOut','va6','venu3s']);
  assert.ok(!ids(r.matches).includes('lilyBand'));
  assert.deepEqual(ids(orderForShoppers(r.matches,{query:'שעון נשים',isOnSale:()=>false})).slice(0,2),['lily','lilyOut']);
});

test('"משקל" is the INDEX scale', async () => {
  const r=await guardGarminSearch({query:'משקל',products,profile,engine:engine([products[0]])});
  assert.deepEqual(ids(r.matches),['index']);
});

test('while typing, titles that start with the words lead; the most common completion first', async () => {
  const end=await guardGarminSuggest({query:'end',products,profile,suggest:engine([products[7]])});
  assert.equal(end.matches[0].id,'enduro');
  const ci=await guardGarminSuggest({query:'ci',products,profile,suggest:engine([products[10]])});
  assert.ok(ci.tiers.get('cirqa1')<ci.tiers.get('citron'));
  // A number is a whole model number: "7" is the fēnix 7, not "47mm" alone.
  const f7=await guardGarminSuggest({query:'fenix 7',products,profile,suggest:engine([])});
  assert.deepEqual(ids(f7.matches).sort(),['f7','f7band']);
});

test('at most two rows of a model come first; more colours follow the other products of their kind', () => {
  const list=[p('a1','Forerunner® 265 | A'),p('a2','Forerunner® 265 | B'),p('a3','Forerunner® 265 | C'),p('b1','Forerunner® 965 | A'),p('ch','מטען לשעוני GARMIN')];
  assert.deepEqual(ids(fewPerModel(list)),['a1','a2','b1','a3','ch']);
});

test('the prices decide the sale flag; live prices replace the module copy', async () => {
  assert.equal(withSaleFromPrice({price:1849,regularPrice:1849,onSale:true}).onSale,false);
  assert.equal(withSaleFromPrice({price:1510,regularPrice:1849}).onSale,true);
  const collection={find:(q)=>({toArray:async()=>[{id:31044,price:1849,regular_price:1849,stockStatus:'instock'}].filter(r=>q.id.$in.includes(r.id))})};
  const [card]=await withLivePrices(collection,[{id:'31044',price:1510,regularPrice:1849,onSale:true,stockStatus:'outofstock'}]);
  assert.deepEqual([card.price,card.regularPrice,card.onSale,card.stockStatus],[1849,1849,false,'instock']);
  const failing={find:()=>({toArray:async()=>{throw Error('down');}})};
  assert.equal((await withLivePrices(failing,[{id:'1',price:5}]))[0].price,5);
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
const {createSearchService}=await import(process.env.CARMELLA_SEARCH_ENGINE||'./tenants/carmella/engine/core/semantic.mjs');
const profile=enabled=>({tenantId:'shipi',productTypes:{},queryAliases:{},semanticAliases:{},scopedAliases:[],colors:{},finishes:{},tagDefinitions:{},rankingRules:[],hookData:{catalogSearchRules:{alwaysResults:enabled}}});
const product=(id,extra={})=>({id,title:'כיסוי לאייפון 18 פרו '+id,tenantId:'shipi',description:'',categories:[],tags:['sxguard0familyiphone18'],colors:[],finishes:[],specifications:{},price:50,stockStatus:'instock',hidden:false,...extra});
const unavailable=async()=>{throw Error('provider unavailable');};

test('always-results survives an exact guard that rejects every candidate and marks alternatives truthfully',async()=>{
 const products=[product('yes'),product('hidden',{hidden:true}),product('sold',{stockStatus:'outofstock'})];
 const search=createSearchService(products,profile(true),unavailable,{lightweightRouter:false,expansion:'off',hooks:{has:n=>n==='rerank',rerank:async()=>[]},retrieve:()=>({status:'matched',plan:{terms:[]},matches:[products[0]],total:1})});
 const r=await search({query:'sxguard0modeliphone99',limit:12});assert.deepEqual(r.matches.map(p=>p.id),['yes']);assert.equal(r.metadata.fullMatch,false);assert.equal(r.metadata.exactMatch,false);assert.equal(r.metadata.alwaysResults,true);assert.ok(r.matches.every(p=>p.matchQuality==='alternative'));
});

test('unknown queries and a failed model still return sellable results',async()=>{
 const products=[product('a'),product('b')];const search=createSearchService(products,profile(true),unavailable,{lightweightRouter:false,expansion:'off',retrieve:()=>({status:'empty',plan:{terms:['xyz']},matches:[],total:0})});
 const r=await search({query:'xyz',limit:12});assert.ok(r.matches.length);assert.equal(r.metadata.fullMatch,false);assert.equal(r.metadata.alwaysResults,true);
});

test('relaxed tenant matches are alternatives, matching family results remain direct, and pagination preserves the labels',async()=>{
 const products=Array.from({length:4},(_,i)=>product(String(i)));const make=()=>createSearchService(products,profile(true),unavailable,{expansion:'off',lightweightRouter:false,retrieve:()=>({status:'matched',plan:{terms:[]},matches:products,total:products.length})});
 const wrong=await make()({query:'sxguard0modeliphone99',limit:2});assert.equal(wrong.metadata.fullMatch,false);assert.ok(wrong.nextCursor);
 const s=make(),first=await s({query:'sxguard0modeliphone99',limit:2}),next=await s({cursor:first.nextCursor,limit:2});assert.ok(next.matches.every(p=>p.matchQuality==='alternative'));assert.equal(next.metadata.fullMatch,false);
 const exact=await make()({query:'sxguard0familyiphone18',limit:2});assert.equal(exact.metadata.fullMatch,true);assert.ok(exact.matches.every(p=>p.matchQuality!=='alternative'));
});

test('the fallback is opt-in and cannot invent results for an empty eligible catalog',async()=>{
 const products=[product('a')];const search=createSearchService(products,profile(false),unavailable,{expansion:'off',hooks:{has:n=>n==='rerank',rerank:async()=>[]},retrieve:()=>({status:'matched',plan:{terms:[]},matches:products,total:1})});assert.equal((await search({query:'sxguard0modeliphone99'})).total,0);
 const empty=createSearchService([product('hidden',{hidden:true})],profile(true),unavailable,{lightweightRouter:false,expansion:'off',retrieve:()=>({status:'empty',plan:{terms:[]},matches:[],total:0})});assert.equal((await empty({query:'xyz'})).total,0);
});

test('autocomplete returns source-backed alternatives without calling a model for an unknown query',async()=>{
 const runtime=process.env.CARMELLA_SEARCH_RUNTIME?pathToFileURL(process.env.CARMELLA_SEARCH_RUNTIME).href:new URL('./tenants/carmella/engine/runtime.mjs',import.meta.url).href;
 const {createDraftRuntime}=await import(runtime),client={...profile(true),badgeRules:[],badgeCandidates:{},pipeline:{}};
 const p={id:'shipi',url:'https://shipi.co.il/',platform:'woocommerce',catalog:{products:[{id:'a',name:'כיסוי לאייפון 18 פרו',status:'ACTIVE',stockStatus:'instock',categories:[],tags:[],price:50},{id:'b',name:'כבל חדש',status:'ACTIVE',stockStatus:'instock',categories:[],tags:[],price:30}]}};
 const rt=createDraftRuntime(p,{number:1,profile:client}),r=await rt.suggest('zxqv999999');assert.ok(r.matches.length);assert.ok(r.matches.every(p=>p.matchQuality==='alternative'));
 const relaxed=await rt.suggest('כיסוי sxguard0modeliphone99');assert.ok(relaxed.matches.length);assert.ok(relaxed.matches.every(p=>p.matchQuality==='alternative'));
});

test('lexical-first answers a guarded compound food query without calling the model',async()=>{
 let calls=0;const products=[product('oil',{title:'שמן זית כתית חדש',tags:['sxguard0kindoil','sxguard0termolive']}),product('tuna',{title:'טונה בשמן זית',tags:['sxguard0kindtuna']})];
 const service=createSearchService(products,profile(true),async()=>{calls++;throw Error('unneeded model');},{lexicalFirst:true,retrieve:()=>({status:'matched',matches:products.slice(0,1),total:1,plan:{terms:[]}})});const r=await service({query:'שמן זית sxguard0kindoil sxguard0termolive'});assert.ok(r.matches.length);assert.equal(r.metadata.llmUsed,false);assert.equal(calls,0);
});

test('internal identity guards preserve the merchant ranking of fresh products',async()=>{
 const {applyRanking}=await import(process.env.CARMELLA_SEARCH_RANKING||'./tenants/carmella/engine/core/ranking.mjs');const products=[{id:'can',title:'עגבניות קלופות',categories:['שימורים']},{id:'fresh',title:'עגבניות טריות',categories:['ירקות']}],rules=[{action:'boost',field:'categories',values:['ירקות'],terms:[],match:'direct',weight:5}];
 assert.equal(applyRanking(products,rules,'עגבניות sxguard0kindtomato').matches[0].id,'fresh');
});

test('rewriting is applied before retrieval and final alternative labeling',async()=>{
 let retrieved='';const products=[product('oil',{tags:['sxguard0kindoil']})],service=createSearchService(products,profile(true),unavailable,{lexicalFirst:true,retrieve:q=>{retrieved=q;return {status:'matched',matches:products,total:1,plan:{terms:[]}};},hooks:{has:n=>n==='rewriteQuery',rewriteQuery:async q=>q+' sxguard0kindmissing'}});
 const r=await service({query:'שמן זית'});assert.ok(retrieved.includes('sxguard0kindmissing'));assert.equal(r.metadata.fullMatch,false);assert.equal(r.metadata.alwaysResults,true);assert.ok(r.matches.every(p=>p.matchQuality==='alternative'));
});

test('minResults fills a short list with the found products\' department first, then the closest products, all labelled',async()=>{
 const cake=(id,extra={})=>product(id,{title:'עוגה '+id,categories:['עוגות'],tags:[],...extra});
 const products=[cake('banana',{title:'עוגה בחושה בננה'}),cake('carrot'),cake('choc'),product('other',{title:'מחית בננה',categories:['מחיות'],tags:[]}),...Array.from({length:40},(_,i)=>product('filler'+i,{title:'מוצר '+i,categories:['כללי'],tags:[]}))];
 const prof={...profile(true),hookData:{catalogSearchRules:{alwaysResults:true,minResults:6}}};
 const search=createSearchService(products,prof,unavailable,{lightweightRouter:false,expansion:'off',retrieve:()=>({status:'matched',plan:{terms:['עוגת','בננה']},matches:[products[0]],total:1})});
 const r=await search({query:'עוגת בננה',limit:12});
 assert.equal(r.matches[0].id,'banana');assert.notEqual(r.matches[0].matchQuality,'alternative');
 assert.deepEqual(r.matches.slice(1,3).map(p=>p.id).sort(),['carrot','choc']);
 assert.ok(r.matches.length>=6);assert.ok(r.matches.slice(1).every(p=>p.matchQuality==='alternative'));
 assert.equal(r.metadata.fullMatch,false);assert.equal(r.metadata.filledAlternatives,r.matches.length-1);
});

test('without minResults a short list is left as it is',async()=>{
 const products=[product('one',{tags:[]}),...Array.from({length:10},(_,i)=>product('x'+i,{tags:[]}))];
 const search=createSearchService(products,profile(true),unavailable,{lightweightRouter:false,expansion:'off',retrieve:()=>({status:'matched',plan:{terms:[]},matches:[products[0]],total:1})});
 const r=await search({query:'כיסוי',limit:12});assert.deepEqual(r.matches.map(p=>p.id),['one']);assert.equal(r.metadata.filledAlternatives,undefined);
});

test('autocomplete finishes an unfinished last word from title words that stand beside the typed ones',async()=>{
 const runtime=process.env.CARMELLA_SEARCH_RUNTIME?pathToFileURL(process.env.CARMELLA_SEARCH_RUNTIME).href:new URL('./tenants/carmella/engine/runtime.mjs',import.meta.url).href;
 // Like the store's policy: a query that opens with "תפוח" (not "תפוח אדמה") asks for apples, and rerank keeps what fits.
 const kind="const kind=q=>/^תפוח אדמה/.test(q)?'potato':/^תפוח/.test(q)?'apple':null;";
 const hooks={transformProduct:{code:"function transformProduct(p){const k=/^תפוח אדמה/.test(p.title)?'potato':/^תפוח/.test(p.title)?'apple':null;return k?{...p,tags:[...(p.tags||[]),'sxguard0kind'+k]}:p;}"},
  rewriteQuery:{code:kind+"function rewriteQuery(q){const k=kind(q);return k?q+' sxguard0kind'+k:q;}"},
  rerank:{code:"function rerank(ms,q){const t=(q.match(/sxguard0[a-z0-9]+/g)||[]),ok=ms.filter(p=>t.every(x=>(p.tags||[]).includes(x)));return (ok.length?ok:ms).map(p=>p.id);}"}};
 const {createDraftRuntime}=await import(runtime),client={...profile(true),tenantId:'carmella',badgeRules:[],badgeCandidates:{},pipeline:{},hooks};
 const row=(id,name,extra={})=>({id,name,status:'ACTIVE',stockStatus:'instock',categories:[],tags:[],price:10,...extra});
 const products=[...['גאלה','פינק ליידי','סמית','חרמון','דלישס','סטארק','אדום','ירוק','מוזהב'].map((v,i)=>row('apple'+i,'תפוח עץ '+v)),row('potato1','תפוח אדמה אדום'),row('potato2','תפוח אדמה לבן'),
  row('mold','תבנית סיליקון לעוגה',{description:'ארטישוק ארטישוק ארטישוק'}),row('art','ארטישוק טרי'),row('art2','ארטישוק מתובל'),row('almond','חלב שקדים'),row('cheese','גבינה מחלב בקר')];
 const rt=createDraftRuntime({id:'carmella',url:'https://www.carmella.co.il/',platform:'woocommerce',catalog:{products}},{number:1,profile:client});
 const potato=await rt.suggest('תפוח אדמ');assert.deepEqual(potato.matches.slice(0,2).map(p=>p.id).sort(),['potato1','potato2']);assert.ok(potato.completed.includes('אדמה'));
 const art=await rt.suggest('ארטיש');assert.ok(['art','art2'].includes(art.matches[0].id));assert.ok(art.matches.findIndex(p=>p.id==='mold')<0||art.matches.findIndex(p=>p.id==='mold')>1);
 assert.equal((await rt.suggest('חלב שק')).matches[0].id,'almond');
 const whole=await rt.suggest('תפוח');assert.ok(whole.matches[0].id.startsWith('apple'));assert.deepEqual(whole.completed,[]);
});

test('a query typed on the wrong keyboard layout, with a stray final ה or a lost first letter is read as the catalog word',async()=>{
 const runtime=process.env.CARMELLA_SEARCH_RUNTIME?pathToFileURL(process.env.CARMELLA_SEARCH_RUNTIME).href:new URL('./tenants/carmella/engine/runtime.mjs',import.meta.url).href;
 const {createDraftRuntime}=await import(runtime),client={...profile(true),tenantId:'carmella',badgeRules:[],badgeCandidates:{},pipeline:{}};
 const row=(id,name,extra={})=>({id,name,status:'ACTIVE',stockStatus:'instock',categories:[],tags:[],price:10,...extra});
 const products=[row('t1','טחינה גולמית'),row('t2','טחינה משומשום מלא'),row('c1','כוסברה ארוזה'),row('c2','כוסברה טחונה'),row('c3','כוסברה אורגנית'),row('s1','זרעי שומשום'),row('h1','דבש פרחים',{description:'Wildflower honey'}),row('y1','שמרים יבשים'),row('m1','מלח משמר'),row('m2','לימון משמר'),row('m3','זית משמר')];
 const rt=createDraftRuntime({id:'carmella',url:'https://www.carmella.co.il/',platform:'woocommerce',catalog:{products}},{number:1,profile:client});await rt.suggest('טח');
 assert.equal(rt.repairQuery('yjhbv'),'טחינה');
 assert.equal(rt.repairQuery('זרעיה שומשום'),'זרעי שומשום');
 assert.equal(rt.repairQuery('וסברה'),'כוסברה');
 assert.equal(rt.repairQuery('יםמקט'),'honey');
 // Known words, short forms of catalog words, real Hebrew and codes are left as typed.
 for(const q of ['טחינה','שמר יבש','אקטימל','7290012637254','וסב'])assert.equal(rt.repairQuery(q),q);
 // The word being typed: a lost first letter only when nothing in the catalog begins with it.
 assert.equal(rt.repairQuery('וסברה',{typing:true}),'כוסברה');assert.equal(rt.repairQuery('וסב',{typing:true}),'וסב');
 const tomato=createDraftRuntime({id:'carmella',url:'https://www.carmella.co.il/',platform:'woocommerce',catalog:{products:[row('a','עגבניה תמר'),row('b','עגבניה שרי'),row('c','עגבניות מגי'),row('d','מלפפון')]}},{number:1,profile:client});
 assert.ok((await tomato.suggest('עגבן')).matches.slice(0,3).every(p=>['a','b','c'].includes(p.id)));
});

test('a request nothing resembles answers with popular products of several departments, without asking the model again',async()=>{
 let calls=0;const products=[...Array.from({length:20},(_,i)=>product('a'+String(i).padStart(2,'0'),{title:'ריגטוני '+i,categories:['פסטה'],tags:[],popularity:1})),...['פירות','ירקות','חלב'].flatMap((c,k)=>[1,2,3].map(i=>product(c+i,{title:c+' מוצר '+i,categories:[c],tags:[],popularity:100-k*10-i})))];
 const search=createSearchService(products,profile(true),async()=>{calls++;return {data:{matches:[],alternatives:[]}};},{lightweightRouter:false,expansion:'off',retrieve:()=>({status:'empty',plan:{terms:['סימפוניה']},matches:[],total:0})});
 const r=await search({query:'סימפוניה',limit:12}),ids=r.matches.map(p=>p.id);assert.deepEqual(ids,['פירות1','פירות2','ירקות1','ירקות2','חלב1','חלב2','a00','a01']);
 assert.ok(r.matches.every(p=>p.matchQuality==='alternative'));assert.equal(r.metadata.popularFallback,true);assert.equal(r.metadata.fullMatch,false);
 const before=calls;await search({query:'סימפוניה',limit:12});assert.equal(calls,before);
});

test('when the model finds nothing similar, products that only share a word are not offered; when it fails, they are',async()=>{
 const products=[product('share',{title:'רוטב לבן חריף',categories:['רטבים'],tags:[]}),product('best',{title:'בננה',categories:['פירות'],tags:[],popularity:50})];
 const run=generate=>createSearchService(products,profile(true),generate,{lightweightRouter:false,expansion:'off',retrieve:()=>({status:'empty',plan:{terms:['שולחן','לבן']},matches:[],total:0})})({query:'שולחן לבן',limit:12});
 assert.equal((await run(async()=>({data:{matches:[]}}))).matches[0].id,'best');assert.deepEqual((await run(unavailable)).matches.map(p=>p.id),['share']);
});

test('the alternatives the selector named in its own call are shown, without a second call',async()=>{
 const stages=[],products=[product('cauliflower',{title:'כרובית',categories:['ירקות'],tags:[]}),product('best',{title:'בננה',categories:['פירות'],tags:[],popularity:50})];
 const generate=async({stage})=>{stages.push(stage);return {data:stage==='interpret'?{intent:'ירק',categories:['ירקות'],terms:[],requirements:['רומנסקו'],maxPrice:null,minPrice:null,colors:[],finishes:[],tags:[],clarification:''}:{matches:[],alternatives:[{id:'cauliflower',reason:'ירק ממשפחת הכרוביים',missing:['רומנסקו']}]}};};
 const r=await createSearchService(products,profile(true),generate,{lightweightRouter:false,expansion:'off',retrieve:()=>({status:'empty',plan:{terms:['רומנסקו']},matches:[],total:0})})({query:'רומנסקו',limit:12});
 assert.equal(r.matches[0].id,'cauliflower');assert.equal(r.matches[0].alternativeReason,'ירק ממשפחת הכרוביים');assert.deepEqual(stages,['interpret','select']);
});

import {readFileSync,existsSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {createDraftRuntime} from './engine/runtime.mjs';
import {processProduct} from './engine/core/core.mjs';
import {hash} from './engine/core/hash.mjs';
import {createSessions} from './sessions.mjs';
import {guardGarminSearch,guardGarminSuggest} from '../garmin/search-guard.mjs';
import {orderForShoppers,fewPerModel,accessoryLast} from '../garmin/shopper-order.mjs';
const read=name=>JSON.parse(readFileSync(new URL(name,import.meta.url),'utf8'));
export const manifest=read('./semantix.module.json');
const LIVE=["price","regularPrice","stockStatus","hidden","status","url","image"];
const strings=v=>Array.isArray(v)?v.map(x=>typeof x==='string'?x:x?.name).filter(x=>typeof x==='string'):typeof v==='string'&&v?[v]:[];
const number=v=>v===null||v===undefined||v===''?null:Number.isFinite(Number(v))?Number(v):null;
// Merchant-row fields the engine card lacks but a storefront needs: the platform's own item id (add to cart, tracking),
// its catalog number, the subtitle, the sale flag and sale price, the feed's offer id and the per-format price labels
// a card template prints (specialLabel: printed / digital / club). Only these ride along; the engine's own fields win on a clash.
const SOURCE_FIELDS=['ItemID','Makat','Subtitle','onSale','offerId','salePrice','specialLabel'];
const sources=new WeakMap();
export function withSource(rows){
 let byId=sources.get(rows);
 if(!byId){byId=new Map();for(const r of rows){const s={};for(const k of SOURCE_FIELDS)if(r[k]!==undefined&&r[k]!==null)s[k]=r[k];if(Object.keys(s).length)byId.set(String(r.id??r._id),s);}sources.set(rows,byId);}
 return p=>{const s=byId.get(String(p.id))||byId.get(String(p.id).split(':').pop());return s?{...s,...p}:p;};
}
// A merchant Mongo row in the engine's raw shape (as the studio imports existing clients).
export function adaptRow(row){
 return {id:String(row.id??row._id),name:row.name||row.title||'',sku:String(row.sku||''),raw:{sku:String(row.sku||'')},url:row.url||row.permalink,image:row.image||row.images?.[0]?.src||row.images?.[0]||null,
  price:number(row.price),regularPrice:number(row.regularPrice??row.regular_price),currency:row.currency||null,
  stockStatus:row.stockStatus||row.stock_status||'unknown',status:row.status||'ACTIVE',
  // Hidden as the studio imports it: the store's own flag, "not in store", or a catalog visibility of "hidden".
  hidden:row.hidden===true||row.notInStore===true||row.catalog_visibility==='hidden',
  categories:strings(row.categories?.length?row.categories:row.category),tags:[...new Set([...strings(row.tags),...strings(row.siteTags)])],
  // Style and script blocks go with their contents: new product pages open with a long <style> block.
  description:String(row.description||row.short_description||'').replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ').replace(/<!--[\s\S]*?-->/g,' ').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim().slice(0,18000),specifications:row.specifications&&typeof row.specifications==='object'&&!Array.isArray(row.specifications)?row.specifications:{}};
}
// Enriched snapshot cards with live commercial fields; new products are processed with the same profile. seen collects
// the ids of the live rows the cards cover.
// The snapshot's onSale flag goes stale while price/regularPrice are live: a price below the regular price is a sale
// (what the store's own cards strike through), whatever the flag says.
// When the sale ends (07.12.2026) the flag stays true while price = regular price, so with both prices known the prices decide.
export function withSaleFromPrice(card){
 const p=number(card.price),r=number(card.regularPrice);
 if(p===null||r===null||p<=0)return card;
 const sale=r>p;return card.onSale===sale?card:{...card,onSale:sale};
}
// The module's rows and runtime are refreshed twice a day; prices change at once (the November sale ended on the morning
// of 07.12 and suggestions kept showing it). The rows about to be shown are read again from the store's products: price,
// regular price and stock. One indexed lookup; on failure the cards stay as they are.
export async function withLivePrices(collection,matches){
 if(!collection?.find||!matches.length)return matches;
 const key=p=>String(p.id).split(':').pop(),ids=[...new Set(matches.map(key))],nums=ids.map(Number).filter(Number.isFinite);
 try{
  const rows=await collection.find({id:{$in:[...ids,...nums]}},{projection:{_id:0,id:1,price:1,regularPrice:1,regular_price:1,stockStatus:1,stock_status:1},maxTimeMS:500}).toArray();
  const byId=new Map(rows.map(r=>[String(r.id),r]));
  return matches.map(p=>{const r=byId.get(key(p));if(!r)return p;const next={...p},price=number(r.price),regular=number(r.regularPrice??r.regular_price),stock=r.stockStatus||r.stock_status;
   if(price!==null)next.price=price;if(regular!==null)next.regularPrice=regular;if(stock)next.stockStatus=stock;return withSaleFromPrice(next);});
 }catch(e){console.error('[SEMANTIX '+manifest.slug+'] live prices -',e.message);return matches;}
}
// Every product on sale comes before the rest of the same search (each group keeps its own order). Runs on the whole
// result list before it is paged, so page 2 never holds a sale that page 1 lacks.
export const isOnSale=p=>p?.onSale===true||withSaleFromPrice(p||{}).onSale===true;
export function saleFirst(matches){
 const sale=[],rest=[];for(const p of matches)(isOnSale(p)?sale:rest).push(p);
 return sale.length&&rest.length?[...sale,...rest]:matches;
}
export function mergeLive(cards,rows,profile,tenantId,seen=new Set()){
 const live=new Map(rows.map(r=>{const a=adaptRow(r);return [a.id,a];})),out=[];
 for(const c of cards){const key=String(c.id).split(':').pop(),row=live.get(String(c.id))||live.get(key);if(!row)continue;seen.add(row.id);
  const next={...c};for(const k of LIVE)if(row[k]!==undefined&&row[k]!==null)next[k]=row[k];out.push(withSaleFromPrice(next));}
 const client={...profile,tenantId,version:'semantix-mini',publishedStatuses:['ACTIVE','publish']};
 for(const [id,row] of live)if(!seen.has(id))out.push(withSaleFromPrice(processProduct(row,client)));
 return out;
}
// The module's data (approved revision: profile + enriched cards) is published by the studio to the store's own
// database: semantix_module → "<slug>:head" points at a gzip edition stored in parts. The head is one _id lookup,
// checked at most every checkMs; an edition is downloaded only when its digest changes. Local profile.json/snapshot.json
// (a downloaded ZIP) are used only while nothing is published. A failed check keeps serving the edition in memory.
// An edition keeps its parsed cards only until the build that uses them: the runtime then holds its own copy, and a
// later live rebuild downloads the edition again by digest (or rereads the local snapshot.json).
export async function loadEdition(store,head){
 const parts=await store.find({kind:'part',slug:manifest.slug,digest:head.digest}).toArray();
 if(parts.length!==head.parts)throw Error('Published module is incomplete');
 const bytes=v=>v?._bsontype==='Binary'?Buffer.from(v.buffer):Buffer.from(v);
 const gz=Buffer.concat(parts.sort((a,b)=>a.part-b.part).map(p=>bytes(p.data)));
 if(createHash('sha256').update(gz).digest('hex').slice(0,24)!==head.digest)throw Error('Published module is corrupt');
 return {...JSON.parse(gunzipSync(gz).toString('utf8')),digest:head.digest,parts:head.parts};
}
const snapshotOf=async(e,store)=>e.snapshot??(e.digest==='local'?read('./snapshot.json'):(await loadEdition(store,e)).snapshot);
const local=()=>{const has=n=>existsSync(new URL(n,import.meta.url));return has('./profile.json')&&has('./snapshot.json')?{revision:manifest.revision,profile:read('./profile.json'),digest:'local'}:null;};
// The live-rows part of the fingerprint, once per rows array (the loader returns the same array until it refreshes,
// and a refresh is a new array): hashing the whole catalog on every search and suggestion cost CPU and garbage.
const prints=new WeakMap();
const rowsPrint=rows=>{let p=prints.get(rows);if(p===undefined)prints.set(rows,p=hash(rows.map(r=>[r.id??r._id,...LIVE.map(k=>r[k]??r[k==='stockStatus'?'stock_status':k]??null),r.catalog_visibility??null,r.notInStore??null])));return p;};
// Live rows the built edition already covers with enriched cards are cut down to what the fingerprint, the live fields,
// the hidden rule and withSource read; their text (description, specifications, images...) stays only in the runtime.
// Rows the edition lacks keep everything: a build processes them as new products. Only the module's own row loader
// (it can reload) has its rows slimmed, in place, so a caller's own array is never changed.
const SLIM_FIELDS=['_id','id','price','regularPrice','regular_price','currency','stockStatus','stock_status','status','hidden','notInStore','catalog_visibility','lastSeenAt','url','permalink','image',...SOURCE_FIELDS];
const slim=new WeakSet();
function slimRow(r){const s={};for(const k of SLIM_FIELDS)if(r[k]!==undefined)s[k]=r[k];if(!r.image&&r.images?.length)s.images=[r.images[0]];slim.add(s);return s;}
function compact(rows,covered){for(let i=0;i<rows.length;i++){const r=rows[i];if(!slim.has(r)&&covered.has(String(r.id??r._id)))rows[i]=slimRow(r);}}
// A slimmed row this edition has no card for would be processed from its live fields alone.
function uncovered(cards,rows){if(!rows.some(r=>slim.has(r)))return false;const ids=new Set();for(const c of cards){ids.add(String(c.id));ids.add(String(c.id).split(':').pop());}
 return rows.some(r=>slim.has(r)&&!ids.has(String(r.id??r._id)));}
// liveRebuildMs: a rebuild of the whole runtime costs seconds of CPU on a large catalog and blocks every search on the
// server meanwhile, so live price/stock changes are folded in twice a day (a new edition is built at once).
export function createTenantSearch({loadRows,checkMs=30000,liveRebuildMs=43200000,now=Date.now}={}){
 let fingerprint=null,runtime=null,edition=null,checkedAt=-Infinity,checking=null,building=null,builtDigest=null,builtAt=-Infinity,covered=null;
 async function published(store){
  if(store&&now()-checkedAt>=checkMs)checking??=(async()=>{
   try{const head=await store.findOne({_id:manifest.slug+':head'},{projection:{digest:1,parts:1,revision:1}});
    if(head&&head.digest!==edition?.digest)edition=await loadEdition(store,head);else if(!head&&edition?.digest!=='local')edition=null;checkedAt=now();}
   catch(e){if(!edition)throw e;console.error('[SEMANTIX '+manifest.slug+'] keeping revision',edition.revision,'-',e.message);checkedAt=now();}
   finally{checking=null;}})();
  if(checking)await checking;
  return edition??=local()??(()=>{throw Error('No published module data');})();
 }
 async function current(collection,store){
  const e=await published(store),rows=await loadRows(collection),print=e.digest+':'+rowsPrint(rows);
  // The first build answers this request. Later changes (a new edition, live price or stock) are built in the background
  // while the previous runtime keeps answering, so no shopper waits for a rebuild of the whole catalog.
  if(!runtime)await (building??=build(e,rows,collection,store).finally(()=>{building=null;}));
  else if(print!==fingerprint&&!building&&(e.digest!==builtDigest||now()-builtAt>=liveRebuildMs))building=new Promise(r=>setTimeout(r,0)).then(()=>build(e,rows,collection,store))
   .catch(err=>console.error('[SEMANTIX '+manifest.slug+'] rebuild failed, keeping revision',runtime.revision,'-',err.message)).finally(()=>{building=null;});
  // Rows refreshed since the last build are slimmed against the edition that build used.
  if(loadRows.reload&&covered&&builtDigest===e.digest)compact(rows,covered);
  runtime.attach=withSource(rows);
  return runtime;
 }
 async function build(e,rows,collection,store){
  const s=await snapshotOf(e,store);
  // Rows slimmed against an earlier edition that this one does not carry are read again in full.
  if(loadRows.reload&&uncovered(s.productCards,rows))rows=await loadRows.reload(collection);
  const seen=new Set(),cards=mergeLive(s.productCards,rows,e.profile,manifest.tenantId,seen);
  const next=createDraftRuntime({id:manifest.tenantId,url:manifest.url,platform:manifest.platform,productCards:cards,productCardsProfileHash:hash(e.profile),storeContext:s.storeContext,tagAssignments:s.tagAssignments,studioVectors:s.studioVectors,catalog:{products:[]}},{number:e.revision,profile:e.profile},{strictAlternatives:true});
  next.revision=e.revision;next.attach=withSource(rows);runtime=next;fingerprint=e.digest+':'+rowsPrint(rows);builtDigest=e.digest;builtAt=now();covered=seen;delete e.snapshot;
  if(loadRows.reload)compact(rows,seen);
 }
 // Page size when the storefront sends no limit: the tenant's pipeline.pageSize (published with the profile), else 12.
 const search=async function({collection,sessions,moduleStore,request}){
  const limit=request.limit??(await published(moduleStore)).profile?.pipeline?.pageSize??12;if(!Number.isInteger(limit)||limit<1||limit>50)throw Error('Invalid limit');
  if(request.cursor){if(request.query!==undefined)throw Error('Invalid request');if(!sessions)throw Error('Search expired; start a new search');return createSessions(sessions).read(request.cursor,limit);}
  const rt=await current(collection,moduleStore);
  // The guard may pass the search in the catalog's spelling; the shopper's own words stay in the request.
  const engine=async(query=request.query)=>{let r=await rt.search({query,limit:50});const all=[...r.matches];
   while(r.nextCursor&&all.length<500){r=await rt.search({cursor:r.nextCursor,limit:50});all.push(...r.matches);}return {...r,matches:all};};
  // Service questions, part numbers and watch bands have rules of their own (tenants/garmin/search-guard.mjs).
  const r=await guardGarminSearch({query:request.query,products:rt.products,profile:rt.profile,engine}),matches=r.matches;
  // Buyable sale first, sold-out colours after the in-stock ones, best sellers on broad watch searches (tenants/garmin/shopper-order.mjs).
  const merchandised=request.merchandise?await request.merchandise(matches.map(rt.attach)):matches.map(rt.attach);
  const attached=orderForShoppers(await withLivePrices(collection,merchandised),{query:request.query,isOnSale}),result={...r,matches:attached,total:attached.length,nextCursor:null,metadata:{...r.metadata,searchEngine:'semantix-'+manifest.slug,revision:rt.revision}};
  return sessions?createSessions(sessions).save(result,limit):{...result,matches:attached.slice(0,limit)};
 };
 // Suggestions while the shopper types: the same edition and live rows as search, answered from the index only.
 search.suggest=async({collection,moduleStore,query,limit})=>{
  const rt=await current(collection,moduleStore);if(typeof rt.suggest!=='function')throw Error('Engine has no suggestions; export the module again');
  // The Garmin store rules decide the list (tenants/garmin/search-guard.mjs), from a wider pool than the rows shown;
  // prices and stock are read live, then the shopper order, at most two rows per model first.
  const r=await guardGarminSuggest({query,products:rt.products,profile:rt.profile,suggest:q=>rt.suggest(q,{limit:24})});
  const live=await withLivePrices(collection,r.matches.slice(0,60).map(rt.attach));
  let list=orderForShoppers(live,{query,isOnSale});
  // Titles that start with the typed words keep their lead (tiers); inside each, products before their bands, then in stock first.
  if(r.tiers?.size){const tier=p=>r.tiers.get(String(p.id))??Infinity,pos=new Map(list.map((p,i)=>[p,i]));
   list=[...list].sort((a,b)=>tier(a)-tier(b)||(tier(a)<Infinity?accessoryLast(a,query)-accessoryLast(b,query)||(b.stockStatus==='instock')-(a.stockStatus==='instock'):0)||pos.get(a)-pos.get(b));}
  // A model number typed ("265", "venu 4") wants that model's colours; a series or a word gets more models.
  if(!/\d/.test(query))list=fewPerModel(list);
  const {tiers,...rest}=r;
  return {...rest,matches:list.slice(0,limit),revision:rt.revision};
 };
 return search;
}
// Default Mongo loader: the merchant's products collection. Only the first load makes a search wait: rows older than ttlMs
// are refreshed in the background while the cached ones keep answering (a failed refresh keeps them). Every refresh
// decodes the whole collection; it runs twice a day, like the live rebuild that uses it.
export function createRowLoader({ttlMs=43200000,now=Date.now,max=60000}={}){
 let cached=null,expires=0,pending=null;
 const get=async collection=>{
  if(cached){if(now()>=expires&&!pending)load(collection).catch(e=>console.error('[SEMANTIX '+manifest.slug+'] catalog refresh failed -',e.message));return cached;}
  return load(collection);
 };
 // A fresh full read, for a build that finds rows slimmed against another edition.
 get.reload=collection=>load(collection);
 return get;
 function load(collection){
  if(pending)return pending;
  pending=(async()=>{const cursor=collection.find({},{projection:{_id:1,id:1,name:1,title:1,sku:1,url:1,permalink:1,image:1,images:1,price:1,regularPrice:1,regular_price:1,currency:1,stockStatus:1,stock_status:1,status:1,hidden:1,notInStore:1,catalog_visibility:1,categories:1,category:1,tags:1,siteTags:1,description:1,short_description:1,specifications:1,...Object.fromEntries(SOURCE_FIELDS.map(k=>[k,1]))},maxTimeMS:20000}).limit(max+1).batchSize(500);
   try{const rows=await cursor.toArray();if(rows.length>max)throw Error('Catalog exceeds safety limit');cached=rows;expires=now()+ttlMs;return rows;}finally{await cursor.close?.();}})()
   .finally(()=>{pending=null;});
  return pending;
 }
}

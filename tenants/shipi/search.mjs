import {readFileSync,existsSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {createDraftRuntime} from './engine/runtime.mjs';
import {processProduct,retiredRows} from './engine/core/core.mjs';
import {hash} from './engine/core/hash.mjs';
import {createSessions} from './sessions.mjs';
import {orderResults} from './relevance.mjs';
import {shopperQuery} from './query.mjs';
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
export function adaptRow(row,retired=()=>false){
 return {id:String(row.id??row._id),name:row.name||row.title||'',sku:String(row.sku||''),url:row.url||row.permalink,image:row.image||row.images?.[0]?.src||row.images?.[0]||null,
  price:number(row.price),regularPrice:number(row.regularPrice??row.regular_price),currency:row.currency||null,
  stockStatus:row.stockStatus||row.stock_status||'unknown',status:row.status||'ACTIVE',
  // Hidden as the studio imports it: the store's own flag, "not in store", a catalog visibility of "hidden", or an
  // row the store has retired (dead product page, never seen by a sync, or out of stock with no price / missed by the latest sync — retiredRows).
  hidden:row.hidden===true||row.notInStore===true||row.catalog_visibility==='hidden'||retired(row),
  categories:strings(row.categories?.length?row.categories:row.category),tags:[...new Set([...strings(row.tags),...strings(row.siteTags),...(row.isWooPopular===true?['isWooPopular']:[])])],
  // WooCommerce's popular flag and sales count, read live: the engine lifts popular products by default, best sellers first.
  ...(typeof row.isWooPopular==='boolean'&&{popular:row.isWooPopular}),...(Number(row.total_sales)>0&&{popularity:Number(row.total_sales)}),
  description:String(row.description||row.short_description||'').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim().slice(0,18000),specifications:row.specifications&&typeof row.specifications==='object'&&!Array.isArray(row.specifications)?row.specifications:{}};
}
// The store renamed the product since the edition was built (punctuation and quote marks aside).
const plain=s=>String(s||'').normalize('NFKC').replace(/&#?\w+;/g,' ').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
export const renamed=(card,name)=>!!plain(name)&&plain(name)!==plain(card.title);
// A renamed product is typed and tagged again from its current name: without shipiSearch the runtime runs the tenant's
// transform on it, like a new product. What the edition knew besides the title (attributes, description) is kept.
function renameCard(next,row,client){
 const fresh=processProduct(row,client),{shipiSearch,shipiCanonicalTitle,...attributes}=next.specifications||{};
 return {...next,...fresh,id:next.id,sku:row.sku||next.sku,badges:next.badges||fresh.badges,description:next.description||fresh.description,specifications:{...attributes,...fresh.specifications}};
}
// The store writes the same phone "אייפון אייר" and "אייפון 17 אייר": products of the second name also carry the first's model.
const AIR='sxguard0modeliphoneair';
function airModel(p){
 const s=p.specifications?.shipiSearch;if(!s?.models?.includes('iphone17air')||s.models.includes('iphoneair'))return p;
 return {...p,tags:[...(p.tags||[]),AIR],specifications:{...p.specifications,shipiSearch:{...s,models:[...s.models,'iphoneair'],tags:[...(s.tags||[]),AIR]}}};
}
// Enriched snapshot cards with live commercial fields; new products are processed with the same profile. seen collects
// the ids of the live rows the cards cover.
export function mergeLive(cards,rows,profile,tenantId,seen=new Set()){
 const retired=retiredRows(rows),live=new Map(rows.map(r=>{const a=adaptRow(r,retired);return [a.id,a];})),out=[],client={...profile,tenantId,version:'semantix-mini',publishedStatuses:['ACTIVE','publish']};
 for(const c of cards){const key=String(c.id).split(':').pop(),row=live.get(String(c.id))||live.get(key);if(!row)continue;seen.add(row.id);
  let next={...c};if(renamed(c,row.name))next=renameCard(next,row,client);for(const k of LIVE)if(row[k]!==undefined&&row[k]!==null)next[k]=row[k];
  // The store's own row decides the SKU: edition cards built from the crawl can lack it, and the store can change it.
  if(row.sku)next.sku=row.sku;
  // The store's popular flag and sales follow the live rows, so a newly popular product is lifted without a new edition.
  if(row.popular!==undefined){const tags=(next.tags||[]).filter(t=>t!=='isWooPopular');next.tags=row.popular?[...tags,'isWooPopular']:tags;}
  if(row.popularity)next.popularity=row.popularity;out.push(airModel(next));}
 // processProduct reads the SKU from the platform's raw record only, so a row added after the edition lost its barcode.
 for(const [id,row] of live)if(!seen.has(id))out.push({...processProduct(row,client),...(row.sku&&{sku:row.sku}),...(row.popularity&&{popularity:row.popularity})});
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
const rowsPrint=rows=>{let p=prints.get(rows);if(p===undefined)prints.set(rows,p=hash(rows.map(r=>[r.id??r._id,...LIVE.map(k=>r[k]??r[k==='stockStatus'?'stock_status':k]??null),r.catalog_visibility??null,r.notInStore??null,r.lastSeenAt??null,r.pageCheck?.status??null,r.isWooPopular??null,r.total_sales??null,r.name??r.title??null,r.sku??null])));return p;};
// Live rows the built edition already covers with enriched cards are cut down to what the fingerprint, the live fields,
// the hidden rule and withSource read; their text (description, specifications, images...) stays only in the runtime.
// Rows the edition lacks keep everything: a build processes them as new products. Only the module's own row loader
// (it can reload) has its rows slimmed, in place, so a caller's own array is never changed.
const SLIM_FIELDS=['_id','id','name','title','sku','price','regularPrice','regular_price','currency','stockStatus','stock_status','status','hidden','notInStore','catalog_visibility','lastSeenAt','pageCheck','isWooPopular','total_sales','url','permalink','image',...SOURCE_FIELDS];
const slim=new WeakSet();
function slimRow(r){const s={};for(const k of SLIM_FIELDS)if(r[k]!==undefined)s[k]=r[k];if(!r.image&&r.images?.length)s.images=[r.images[0]];slim.add(s);return s;}
function compact(rows,covered){for(let i=0;i<rows.length;i++){const r=rows[i];if(!slim.has(r)&&covered.has(String(r.id??r._id)))rows[i]=slimRow(r);}}
// A slimmed row this edition has no card for, or that was renamed, would be processed from its live fields alone.
function uncovered(cards,rows){if(!rows.some(r=>slim.has(r)))return false;const ids=new Map();for(const c of cards){ids.set(String(c.id),c);ids.set(String(c.id).split(':').pop(),c);}
 return rows.some(r=>{if(!slim.has(r))return false;const c=ids.get(String(r.id??r._id));return !c||renamed(c,r.name||r.title);});}
// The runtime folds live rows in once a week, and search reads the store's flags on every request (merchant-ranking.mjs).
// Suggestions do the same here: a product the store removed, hid or sold out since the build is not suggested, and the
// price is the current one. A failed read keeps the engine's list.
export async function stillSold(collection,matches,staff=false){
 if(!matches.length)return matches;
 try{
  const ids=matches.map(p=>String(p.id).split(':').pop()),rows=await collection.find({id:{$in:ids.flatMap(id=>Number.isFinite(Number(id))?[id,Number(id)]:[id])}},
   {projection:{_id:0,id:1,hidden:1,notInStore:1,catalog_visibility:1,status:1,stockStatus:1,stock_status:1,price:1,regularPrice:1,regular_price:1},maxTimeMS:1500}).toArray();
  const byId=new Map(rows.map(r=>[String(r.id),r]));
  return matches.flatMap((p,i)=>{const r=byId.get(ids[i]);if(!r)return [];const stock=r.stockStatus||r.stock_status;
   if(r.hidden===true||r.notInStore===true||r.catalog_visibility==='hidden'||(r.status&&!['ACTIVE','active','publish','published'].includes(r.status))||(!staff&&stock==='outofstock'))return [];
   return [{...p,...(number(r.price)>0&&{price:number(r.price)}),...(number(r.regularPrice??r.regular_price)>0&&{regularPrice:number(r.regularPrice??r.regular_price)}),...(stock&&{stockStatus:stock})}];});
 }catch(e){console.error('[SEMANTIX '+manifest.slug+'] live suggestion check failed -',e.message);return matches;}
}
// liveRebuildMs: a rebuild of the whole runtime costs seconds of CPU on a large catalog and blocks every search on the
// server meanwhile, so live price/stock changes are folded in once a week (a new edition is built at once).
export function createTenantSearch({loadRows,checkMs=30000,liveRebuildMs=604800000,now=Date.now}={}){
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
  const next=createDraftRuntime({id:manifest.tenantId,url:manifest.url,platform:manifest.platform,productCards:cards,productCardsProfileHash:hash(e.profile),storeContext:s.storeContext,tagAssignments:s.tagAssignments,studioVectors:s.studioVectors,catalog:{products:[]}},{number:e.revision,profile:e.profile},{releaseBase:true});
  next.revision=e.revision;next.attach=withSource(rows);runtime=next;fingerprint=e.digest+':'+rowsPrint(rows);builtDigest=e.digest;builtAt=now();covered=seen;delete e.snapshot;
  if(loadRows.reload)compact(rows,seen);
 }
 // Page size when the storefront sends no limit: the tenant's pipeline.pageSize (published with the profile), else 12.
 const search=async function({collection,sessions,moduleStore,request}){
  const limit=request.limit??(await published(moduleStore)).profile?.pipeline?.pageSize??12;if(!Number.isInteger(limit)||limit<1||limit>50)throw Error('Invalid limit');
  if(request.cursor){if(request.query!==undefined)throw Error('Invalid request');if(!sessions)throw Error('Search expired; start a new search');return createSessions(sessions).read(request.cursor,limit);}
  const rt=await current(collection,moduleStore),query=shopperQuery(request.query,rt.products),run=request.staff===true&&typeof rt.searchStaff==='function'?rt.searchStaff:rt.search;let r=await run({query,limit:50});const matches=[...r.matches];
  while(r.nextCursor&&matches.length<500){r=await run({cursor:r.nextCursor,limit:50});matches.push(...r.matches);}
  let attached=matches.map(rt.attach),metadata={...r.metadata,searchEngine:'semantix-'+manifest.slug,revision:rt.revision};
  // No clear results: the products the merchant arranged in the dashboard for the fallback phrase replace the engine's
  // guess, in the merchant's order (in stock and shown in the store only). No arrangement, or a failure, keeps the guess.
  if(r.metadata?.noClearResults&&typeof request.fallback==='function'){
   try{const ids=await request.fallback(),byId=new Map();for(const p of rt.products)byId.set(String(p.id).split(':').pop(),p);
    const cards=[...new Set(ids.map(id=>String(id).split(':').pop()))].map(id=>byId.get(id)).filter(p=>p&&p.hidden!==true&&p.stockStatus!=='outofstock');
    if(cards.length){metadata={...metadata,curatedFallback:request.fallbackQuery||true,guessedCount:matches.length};attached=cards.map(rt.attach);}}
   catch(e){metadata={...metadata,curatedFallbackError:e.message};}
  }
  // The dashboard's arrangement for this query (pins first, hidden products out) over the whole list, before it is saved
  // for paging. A failure keeps the engine's list.
  if(typeof request.merchandise==='function'){try{const engine=attached;attached=await request.merchandise(attached);
   // The boost orders products inside a relevance level, not over it; colour variants are spread out (relevance.mjs).
   if(!metadata.curatedFallback)attached=orderResults(attached,engine,query,r.metadata?.correction?.to);}catch(e){metadata={...metadata,merchandiseError:e.message};}}
  const result={...r,matches:attached,total:attached.length,nextCursor:null,metadata};
  return sessions?createSessions(sessions).save(result,limit):{...result,matches:attached.slice(0,limit)};
 };
 // Suggestions while the shopper types: the same edition and live rows as search, answered from the index only.
 search.suggest=async({collection,moduleStore,query,limit,staff=false})=>{
  const rt=await current(collection,moduleStore);if(typeof rt.suggest!=='function')throw Error('Engine has no suggestions; export the module again');
  query=shopperQuery(query,rt.products);const r=await rt.suggest(query,{limit,staff});let live=await stillSold(collection,r.matches,staff);
  // Only when a removed product left a gap: more suggestions of the same query fill the end of the list.
  if(live.length<r.matches.length){const have=new Set(r.matches.map(p=>p.id)),more=(await rt.suggest(query,{limit:Math.min(limit*3,50),staff})).matches.filter(p=>!have.has(p.id));live=[...live,...await stillSold(collection,more,staff)];}
  return {...r,matches:live.slice(0,limit).map(rt.attach),revision:rt.revision};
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
  pending=(async()=>{const cursor=collection.find({},{projection:{_id:1,id:1,name:1,title:1,sku:1,url:1,permalink:1,image:1,images:1,price:1,regularPrice:1,regular_price:1,currency:1,stockStatus:1,stock_status:1,status:1,hidden:1,notInStore:1,catalog_visibility:1,lastSeenAt:1,pageCheck:1,isWooPopular:1,total_sales:1,categories:1,category:1,tags:1,siteTags:1,description:1,short_description:1,specifications:1,...Object.fromEntries(SOURCE_FIELDS.map(k=>[k,1]))},maxTimeMS:20000}).limit(max+1).batchSize(500);
   try{const rows=await cursor.toArray();if(rows.length>max)throw Error('Catalog exceeds safety limit');cached=rows;expires=now()+ttlMs;return rows;}finally{await cursor.close?.();}})()
   .finally(()=>{pending=null;});
  return pending;
 }
}

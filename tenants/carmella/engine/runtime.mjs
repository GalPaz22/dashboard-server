import {processProduct,autocomplete,normalize,stockPolicy} from './core/core.mjs';
import {applyRanking,wordMatches} from './core/ranking.mjs';
import {createSearchService} from './core/semantic.mjs';
import {generate} from './core/gemini.mjs';
import {processGarmin} from './tenants/garmin/index.mjs';
import {hash} from './core/hash.mjs';
import {createIndexRetriever,buildSearchIndex,TOKENIZER} from './core/search-index.mjs';
import {createVectorRanker,createPackedRanker} from './core/embeddings.mjs';
import {createHookRunner,hasHooks} from './core/tenant-hooks.mjs';
export function createDraftRuntime(project,revision,{retrieve:overrideRetrieve,releaseBase=false}={}) {
 const profile={...revision.profile,storeContext:project.storeContext,tenantId:project.id,platform:project.platform,sourceUrl:project.url,version:`studio-${revision.number}`,publishedStatuses:['ACTIVE','publish'],indexPlan:{text:['title','description','specifications'],filter:['productType','colors','finishes','tags','price','stockStatus'],exact:['id','sku','mpn','gtin']}};
 const classifiedTags=new Map();
 for(const [tag,assignment] of Object.entries(project.tagAssignments||{})) {
  if(!Object.hasOwn(profile.tagDefinitions||{},tag)||assignment.definitionHash&&assignment.definitionHash!==hash(profile.tagDefinitions[tag]))continue;
  for(const id of assignment.matchedIds||[]){if(!classifiedTags.has(id))classifiedTags.set(id,[]);classifiedTags.get(id).push(tag)}
 }
 let products=project.productCards?.length&&project.productCardsProfileHash===hash(revision.profile)?project.productCards:project.catalog.products.map(raw=>{
  if(new URL(project.url).hostname.replace(/^www\./,'')==='garmin.co.il')raw=processGarmin(raw);
  raw={...raw,tags:[...new Set([...(raw.tags||[]),...(raw.siteTags||[]),...(classifiedTags.get(String(raw.id))||[])])]};
  const p=processProduct(raw,profile);p.sku=raw.sku||p.sku;if(raw.popularity)p.popularity=raw.popularity;p.mpn=raw.mpn;p.gtin=raw.gtin;p.variants=raw.variants||[];p.priceRange=raw.priceRange;p.badges=Array.isArray(raw.badges)?raw.badges.filter(b=>{if(b.kind==='sale'&&!(Number.isFinite(raw.regularPrice)&&Number.isFinite(raw.price)&&raw.regularPrice>raw.price)){p.issues.push('source-sale-conflict');return false;}if(b.kind==='stock'&&raw.stockStatus!=='outofstock'){p.issues.push('source-stock-conflict');return false;}return true;}).map(b=>({...b})):[];
  if(raw.garmin){p.finishes=raw.garmin.finishes||[];p.garmin=raw.garmin;if(raw.garmin.accessory)p.productType=profile.productTypes.band?.categories.some(c=>p.categories.includes(c))?'band':null;}
  for(const r of profile.badgeRules)if((raw[r.field]||[]).includes(r.value)&&!p.badges.some(b=>b.text===r.text))p.badges.push({text:r.text,kind:'merchant',order:r.order,source:'tenant-rule'});
  p.badges.sort((a,b)=>(a.order||0)-(b.order||0));return p;
 });
 let index=project.searchIndex?.tokenizer===TOKENIZER&&project.searchIndex?.contentHash===hash(products)?project.searchIndex:buildSearchIndex(products,profile.version);
 let retrieve=overrideRetrieve||createIndexRetriever(products,profile,index);
 // A build's vector index (exact content) wins; otherwise the studio's per-product vectors from the processing lab.
 const rankCandidates=project.vectorIndex?.contentHash===hash(products)?createVectorRanker(project.vectorIndex):project.studioVectors?.ids?.length?createPackedRanker(project.studioVectors):null;
 // Tenant functions: rewriteQuery/rerank run per search; transformProduct reshapes the catalog once (in its isolated
 // worker) and the index is rebuilt on the result. If the transform fails, the untransformed catalog keeps serving.
 let hooks=null,hookError=null;if(hasHooks(profile))try{hooks=createHookRunner(profile.hooks,profile.hookData,{tenant:project.id});}catch(e){hookError=e.message;}
 const service=(list,listRetrieve=retrieve)=>createSearchService(list,profile,generate,{...profile.pipeline,maxEntries:10,retrieve:listRetrieve,rankCandidates,hooks});
 let search=service(products);
 let suggestIndex=index,suggestRetrieve=retrieve,prepareProducts=null,suggestList=products,titleTerms=null;
 if(hooks?.has('transformProduct')){let base=search;let ready=null;
  const prepare=()=>ready??=hooks.transformProducts(products).then(list=>{
   suggestIndex=buildSearchIndex(list,profile.version);
   suggestRetrieve=overrideRetrieve||createIndexRetriever(list,profile,suggestIndex);
   suggestList=list;titleTerms=null;
   // A long-lived module keeps one catalog: holding the untransformed one too cost Shipi 216 MB of a 1 GB heap (Nov 2026).
   if(releaseBase){products=list;index=suggestIndex;retrieve=suggestRetrieve;base=null;project.productCards=null;}
   return service(list,suggestRetrieve);
  }).catch(e=>{hookError='transformProduct: '+e.message;return base;});
  prepareProducts=prepare;
  search=async request=>(await prepare())(request);search.ready=prepare;}
 // Suggestions while the shopper types. The same rules as search decide (the tenant's rewriteQuery function, spelling
 // and linked terms, tag / type / price filters, hidden products and the stock policy, the index's order) — but only
 // from the index: no model call, so it answers in the time of a keystroke. The last word may be unfinished, so the
 // catalog's own words that begin with it are tried too, most common first. Each list is ordered the way search orders
 // it — the tenant's ranking rules (boost / bury) for the words it was found with — then products whose title carries
 // the typed words come before products that only mention them elsewhere, out-of-stock products go last under that
 // policy, and the tenant's rerank function (if any) has the last word.
 const clean=s=>normalize(s).replace(/[^\p{L}\p{N}\s]/gu,' ').split(' ').filter(Boolean);
 // Title word → ids of the products whose title carries it, for the catalog suggestions are made from.
 function titleWords(){if(titleTerms?.list!==suggestList){const terms={};for(const p of suggestList)for(const w of new Set(clean(p.title)))(terms[w]??=[]).push(p.id);titleTerms={list:suggestList,terms};}return titleTerms.terms;}
 // A word the catalog does not know is repaired when one reading of the same keys is a catalog word: typed on the other
 // keyboard layout ("yjhbv" = "טחינה", "יםמקט" = "honey"), a stray ה after a final yod ("זרעיה" = "זרעי"), or the first
 // letter lost ("וסברה" = "כוסברה"). A word the catalog knows is never touched, nor numbers or codes.
 const E2H={q:'/',w:"'",e:'ק',r:'ר',t:'א',y:'ט',u:'ו',i:'ן',o:'ם',p:'פ',a:'ש',s:'ד',d:'ג',f:'כ',g:'ע',h:'י',j:'ח',k:'ל',l:'ך',';':'ף',z:'ז',x:'ס',c:'ב',v:'ה',b:'נ',n:'מ',m:'צ',',':'ת','.':'ץ'};
 const FINAL={'ך':'כ','ם':'מ','ן':'נ','ף':'פ','ץ':'צ'};
 const H2E=Object.fromEntries(Object.entries(E2H).map(([a,b])=>[b,a]));
 function repairQuery(query,{typing=false}={}){
  if(typeof query!=='string'||!query.trim())return query;
  const terms=suggestIndex.terms||{},known=w=>Object.hasOwn(terms,w),titled=titleWords();
  const words=query.trim().split(/\s+/);if(words.length>8)return query;
  const out=words.map((word,i)=>{
   const w=normalize(word).replace(/[^\p{L}\p{N}]/gu,'');if(w.length<2||/\d/.test(word)||known(w))return word;
   if(/^[a-z;,.'/]+$/i.test(word)){const he=[...word.toLowerCase()].map(c=>E2H[c]??c).join('');return known(normalize(he))?he:word;}
   if(!/[א-ת]/.test(word))return word;
   if(/יה$/.test(w)&&known(w.slice(0,-1)))return w.slice(0,-1);
   const typed=typing&&i===words.length-1,soft=w.replace(/[ךםןףץ]$/,c=>FINAL[c]);
   // The word being typed lacks its first letter only when no catalog word begins with it ("נגו" → "מנגו", not "נגוע").
   if(typed&&Object.keys(titled).some(t=>t.startsWith(soft)))return word;
   if(w.length>=3&&!['ים','ה','ות','י','ת'].some(x=>known(w+x))){let best=null;for(const l of 'אבגדהוזחטיכלמנסעפצקרשת'){const n=titled[l+w]?.length||0;if(n>=3&&n>(best?.n||0))best={w:l+w,n};}if(best)return best.w;}
   const en=[...word].map(c=>H2E[c]??c).join('').toLowerCase();
   // Hebrew never writes a final letter inside a word ("דקמדשאןםמשך"): such keys were meant in English.
   if(/^[a-z]{3,}$/.test(en)&&(known(en)||/[ךםןףץ](?=[\u05d0-\u05ea])/.test(word)&&(en.match(/[aeiouy]/g)||[]).length/en.length>=0.3))return en;
   return word;});
  // A mixed answer (one word turned to English, the next kept in Hebrew) is a worse guess than the query as typed.
  const english=out.filter((w,i)=>w!==words[i]&&/^[a-z]+$/.test(w)).length;
  if(english&&out.some((w,i)=>w===words[i]&&/[א-ת]/.test(w)))return out.map((w,i)=>/^[a-z]+$/.test(w)&&w!==words[i]?words[i]:w).join(' ');
  return out.join(' ');
 }
 // An unfinished last word ("תפוח אדמ", "ארטיש") is not a word of the catalog, so the literal query reads as something
 // else (apples). The catalog's words that begin with it are tried as whole queries — each rewritten, ranked and reranked
 // as its own search — and products whose title reads the typed words in order come first; the literal query only fills.
 async function finishLastWord(typed,limit){
  // Title words only: descriptions and departments share words with everything ("ממרחים" beside "אגוזי").
  const titled=titleWords();
  const raw=clean(typed);let last=raw.at(-1)||'';
  // A word still being typed ends in a final letter ("עגבן") that the catalog's words carry in its regular form ("עגבניה").
  if(/[ךםןףץ]$/.test(last)&&!Object.hasOwn(titleWords(),last))last=raw[raw.length-1]=last.replace(/[ךםןףץ]$/,c=>FINAL[c]);
  if(last.length<(raw.length>1?1:2)||/^\d+$/.test(last))return null;
  // With words before it, only endings that stand beside those words in some product count, most shared first.
  const keys=Object.keys(titled),before=raw.slice(0,-1).map(w=>new Set(keys.filter(t=>t.startsWith(w)||t.length>=3&&w.startsWith(t)).flatMap(t=>titled[t])));
  const together=t=>before.length?titled[t].filter(id=>before.every(b=>b.has(id))).length:titled[t].length;
  const terms=keys.filter(t=>t.length>last.length&&t.startsWith(last)).map(t=>[t,together(t)]).filter(x=>x[1]>0).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,6).map(x=>x[0]);
  // A whole word of the catalog ("תפוח") keeps the literal search; a rare one that mostly begins longer words ("עי") does not.
  const own=Object.hasOwn(titled,last)?titled[last].length:0;if(!terms.length||own>=3&&own*2>=titled[terms[0]].length)return null;
  const rewrite=async x=>{if(hooks?.has('rewriteQuery'))try{return String(await hooks.rewriteQuery(x)||x);}catch{}return x;};
  const always=profile.hookData?.catalogSearchRules?.alwaysResults===true||profile.hookData?.shipiSearchRules?.alwaysResults===true;
  const seen=new Set(),titles=new Set(),rows=[],applied=new Set(),completed=[],functions=new Set();let plan=null;
  const group=async(q,g)=>{const r=await suggestRetrieve(q);plan??=r?.plan||null;const ranked=applyRanking(r?.matches||[],profile.rankingRules,q);for(const n of ranked.applied)applied.add(n);
   let list=ranked.matches;if(hooks?.has('rerank')&&list.length)try{list=await hooks.rerank(list.slice(0,Math.max(limit*3,24)),q);functions.add('rerank');}catch{}
   const required=q.match(/\bsxguard0[a-z0-9]+\b/g)||[],forbidden=(q.match(/\bsxavoid0[a-z0-9]+\b/g)||[]).map(t=>t.replace(/^sxavoid0/,'sxguard0'));
   const words=clean(q).filter(w=>!/^sx(?:guard|avoid)0/.test(w));let n=0;
   for(const p of list){const t=normalize(p.title);if(seen.has(p.id)||titles.has(t))continue;seen.add(p.id);titles.add(t);n++;
    const off=always&&(required.some(x=>!(p.tags||[]).includes(x))||forbidden.some(x=>(p.tags||[]).includes(x)));
    rows.push({p:off?{...p,matchQuality:'alternative',alternativeReason:'הצעה קרובה מהקטלוג; יש לבדוק את הדגם והמאפיינים בכותרת.'}:p,g,i:rows.length,tier:Math.max(order(raw,p),order(words,p)),off});}
   return n;};
  // 3: the title opens with the typed words; 2: they stand in it in order; 1: each begins a title word.
  const order=(ws,p)=>{const tw=clean(p.title);if(!ws.length)return 0;const fits=(w,t,end)=>!!t&&(t.startsWith(w)||!end&&(t.length>=3&&w.startsWith(t)||wordMatches(w,[t]))),at=j=>ws.every((w,i)=>fits(w,tw[j+i],i===ws.length-1));
   if(at(0))return 3;for(let j=1;j<tw.length;j++)if(at(j))return 2;return ws.every((w,i)=>tw.some(t=>fits(w,t,i===ws.length-1)))?1:0;};
  // Completions the tenant's rules recognize (the rewrite adds a kind or group, not just a required word) go first.
  const known=q=>(q.match(/\bsx(?:guard|avoid)0[a-z0-9]+\b/g)||[]).some(t=>!/^sx(?:guard|avoid)0term/.test(t));
  const asked=await Promise.all(terms.map(async(t,j)=>{const q=await rewrite([...typed.trim().split(/\s+/).slice(0,-1),t].join(' '));return {t,q,j,k:known(q)};}));
  for(const [g,a] of asked.sort((a,b)=>b.k-a.k||a.j-b.j).entries())if(await group(a.q,g))completed.push(a.t);
  if(!rows.length)return null;
  await group(await rewrite(typed),terms.length);
  // Titles that read the typed words in order first, then by completion, then the order each search gave.
  let ranked=rows.sort((a,b)=>(a.off-b.off)||(b.tier>=2)-(a.tier>=2)||a.g-b.g||b.tier-a.tier||a.i-b.i).map(x=>x.p);
  if(stockPolicy(profile)==='last')ranked=[...ranked.filter(p=>p.stockStatus==='instock'),...ranked.filter(p=>p.stockStatus!=='instock')];
  return {query:typed,matches:ranked.slice(0,limit),total:ranked.length,plan,completed,ranking:[...applied],functions:[...functions]};
 }
 async function suggest(query,{limit=8}={}){
  if(!Number.isInteger(limit)||limit<1||limit>50)throw Error('Invalid limit');
  let q=typeof query==='string'?query.trim().slice(0,300):'';if(normalize(q).length<2)return {query:q,matches:[],total:0};
  if(prepareProducts)await prepareProducts();
  if(prepareProducts)await prepareProducts();q=repairQuery(q,{typing:true});
  const unfinished=await finishLastWord(q,limit);if(unfinished)return unfinished;
  if(hooks?.has('rewriteQuery'))try{q=String(await hooks.rewriteQuery(q)||q);}catch{}
  // One row per title: catalogs carry the same product under more than one id.
  const seen=new Set(),titles=new Set(),matches=[],applied=new Set();
  const take=(r,words)=>{const ranked=applyRanking(r?.matches||[],profile.rankingRules,words);for(const name of ranked.applied)applied.add(name);
   for(const p of ranked.matches){const t=normalize(p.title);if(seen.has(p.id)||titles.has(t))continue;seen.add(p.id);titles.add(t);matches.push(p);}};
  const literal=await suggestRetrieve(q);take(literal,q);
  const words=q.split(/\s+/),last=normalize(words.at(-1)),completed=[];
  if(matches.length<limit&&last.length>=2&&!last.includes(' ')){
   const terms=Object.keys(suggestIndex.terms||{}).filter(t=>t!==last&&t.startsWith(last)).sort((a,b)=>suggestIndex.terms[b].length-suggestIndex.terms[a].length||a.localeCompare(b)).slice(0,6);
   for(const t of terms){if(matches.length>=limit*3)break;const before=matches.length;const full=[...words.slice(0,-1),t].join(' ');take(await suggestRetrieve(full),full);if(matches.length>before)completed.push(t);}
  }
  const typed=normalize(q).split(' ').filter(Boolean),inTitle=p=>{const title=normalize(p.title).split(' ');return typed.every(w=>title.some(t=>t.startsWith(w))||wordMatches(w,title))?1:0;};
  let ranked=matches.map((p,i)=>({p,i,t:inTitle(p)})).sort((a,b)=>b.t-a.t||a.i-b.i).map(x=>x.p);
  if(!ranked.length&&profile.hookData?.catalogSearchRules?.alwaysResults===true){
   const candidates=(await suggestRetrieve('')).matches||[],terms=normalize(query).split(' ').filter(t=>t.length>1);
   ranked=candidates.map((p,i)=>({p,i,s:terms.reduce((s,t)=>s+(normalize(p.title).includes(t)?1:0),0)})).sort((a,b)=>b.s-a.s||a.i-b.i).slice(0,Math.max(limit*3,60)).map(x=>x.p);
   if(hooks?.has('rerank')&&ranked.length)try{ranked=await hooks.rerank(ranked,q);}catch{}
   if(!ranked.length)ranked=candidates.slice(0,limit);
   ranked=ranked.map(p=>({...p,matchQuality:'alternative',alternativeReason:'הצעה קרובה מהקטלוג; יש לבדוק את הדגם והמאפיינים בכותרת.'}));
  }
  if(profile.hookData?.catalogSearchRules?.alwaysResults===true){
   const required=q.match(/\bsxguard0[a-z0-9]+\b/g)||[],forbidden=(q.match(/\bsxavoid0[a-z0-9]+\b/g)||[]).map(t=>t.replace(/^sxavoid0/,'sxguard0'));
   ranked=ranked.map(p=>required.some(t=>!(p.tags||[]).includes(t))||forbidden.some(t=>(p.tags||[]).includes(t))?{...p,matchQuality:'alternative',alternativeReason:'הצעה קרובה מהקטלוג; יש לבדוק את הדגם והמאפיינים בכותרת.'}:p);
  }
  if(stockPolicy(profile)==='last')ranked=[...ranked.filter(p=>p.stockStatus==='instock'),...ranked.filter(p=>p.stockStatus!=='instock')];
  const functions=[];if(hooks?.has('rerank')&&ranked.length)try{ranked=await hooks.rerank(ranked.slice(0,Math.max(limit*3,24)),q);functions.push('rerank');}catch{}
  return {query:q,matches:ranked.slice(0,limit),total:ranked.length,plan:literal?.plan||null,completed,ranking:[...applied],functions};
 }
 const answer=async request=>{if(request&&typeof request.query==='string'){if(prepareProducts)await prepareProducts();request={...request,query:repairQuery(request.query)};}return search(request);};answer.ready=search.ready;
 return {search:answer,suggest,repairQuery,autocomplete:query=>autocomplete(products,profile,query),get products(){return products;},profile,get index(){return index;},functions:hooks?.names||[],get functionError(){return hookError;}};
}
export function indexDefinition(profile={}) {
 const fields={name:[{type:'string'},{type:'autocomplete'}],id:{type:'token'},sku:{type:'token'},mpn:{type:'token'},gtin:{type:'token'},variants:{type:'document',dynamic:false,fields:{id:{type:'token'},sku:{type:'token'},mpn:{type:'token'},gtin:{type:'token'}}},description:{type:'string'},specifications:{type:'document',dynamic:true},tenantId:{type:'token'},categories:{type:'token'},tags:{type:'token'},colors:{type:'token'},finishes:{type:'token'},productType:{type:'token'},price:{type:'number'},stockStatus:{type:'token'},hidden:{type:'boolean'}};
 const selected=[...new Set([...Object.keys(fields),...(profile.indexFields||[])])];
 return {name:'tenant_products_v1',definition:{mappings:{dynamic:false,fields:Object.fromEntries(selected.map(k=>[k,fields[k]]))}}};
}

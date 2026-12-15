import {createTenantSearch,createRowLoader,manifest} from './search.mjs';
import {isStaffToken,STAFF_HEADER} from './staff.mjs';
export {manifest};
// Same contract as tenants/garmin/routes.mjs: middleware for POST /search and GET /search/load-more.
// The registry decides whether this tenant answers (control document, rollout, circuit breaker); with onError set, a
// failed new search falls through to the existing pipeline instead of returning an error to the shopper.
export function storefrontResponse(result,modern=true){
 const products=(result.matches||[]).map(p=>({...p,name:p.title??p.name,badges:p.badges||[]}));
 if(!modern)return products;
 const token=result.nextCursor?manifest.tokenPrefix+result.nextCursor:null;
 return {...result,matches:products,products,metadata:{...result.metadata,searchEngine:'semantix-'+manifest.slug},pagination:{totalAvailable:result.total,returned:products.length,hasMore:!!token,nextToken:token,nextCursor:result.nextCursor,secondBatchToken:null,categoryFilterToken:null,hasCategoryFiltering:false}};
}
// The dashboard arrangement (סידור תוצאות) whose products stand in when a search has no clear results.
export const FALLBACK_QUERY='נייד';
// The merchant's arranged products for the fallback phrase, read on every such search so a dashboard edit applies at
// once. The same merchandise step as every module (rules, pins, hidden/sold-out filter); a preview request, so nothing
// is recorded against that phrase.
function fallbackFor(req,merchandise){
 if(typeof merchandise!=='function')return null;
 const shadow={method:'POST',store:shipiStore(req.store),query:{},body:{query:FALLBACK_QUERY},get:h=>String(h).toLowerCase()==='x-semantix-preview'?'dashboard':req.get?.(h)};
 return async()=>(await merchandise(shadow,[])).map(p=>p.id??p._id).filter(id=>id!=null);
}
// Dashboard merchandising (pins, hidden products, permanent rules) for Shipi. Product boost stays with the engine: Shipi
// ranks in tiers (device, exact model, title) and ~2,900 rows carry boost 1, so sorting the whole list by boost would
// bury the product the shopper named. A boost experiment, if one runs, still replaces this.
const NO_BOOST=new Proxy({},{get:(_,k)=>typeof k==='string'?0:undefined});
export const shipiStore=store=>({...store,experimentBoosts:store?.experimentBoosts??NO_BOOST});
export function createTenantRoutes({getDb,merchandise=null,search=createTenantSearch({loadRows:createRowLoader()}),enabled=req=>{const s=req.store?.semantix;return !!s&&s.module===manifest.slug&&s.enabled===true;},onError=null,onServed=()=>{}}={}){
 const mine=req=>!!manifest.dbName&&req.store?.dbName===manifest.dbName;
 // Staff (signed-in store employees, token issued by the plugin) also see sold-out products, after the in-stock ones.
 const staff=req=>isStaffToken(req.get?.(STAFF_HEADER));
 async function send(req,res,next,request,modern,fresh){
  const limit=request.limit===undefined||request.limit===null||request.limit===''?undefined:Number(request.limit);
  if(limit!==undefined&&(!Number.isInteger(limit)||limit<1||limit>50))return res.status(400).json({error:'Invalid limit'});
  if(request.cursor?typeof request.cursor!=='string'||!request.cursor:typeof request.query!=='string'||!request.query.trim()||request.query.length>300)return res.status(400).json({error:'Invalid request'});
  try{const db=await getDb(manifest.dbName);const result=await search({collection:db.collection(req.store.products||manifest.collection||'products'),sessions:db.collection('semantix_'+manifest.slug.replace(/-/g,'_')+'_sessions'),moduleStore:db.collection('semantix_module'),request:{...request,limit,staff:staff(req),...(request.query!==undefined?{fallback:fallbackFor(req,merchandise),fallbackQuery:FALLBACK_QUERY,...(merchandise?{merchandise:matches=>merchandise({...req,method:req.method,body:req.body,query:req.query,get:h=>req.get?.(h),store:shipiStore(req.store)},matches)}:{})}:{})}});
   res.setHeader('X-Semantix-Tenant',manifest.slug+'@'+(result.metadata?.revision??manifest.revision));if(staff(req))res.setHeader('Cache-Control','private, no-store');if(result.nextCursor)res.setHeader('X-Next-Token',manifest.tokenPrefix+result.nextCursor);onServed();return res.json(storefrontResponse(result,modern));}
  catch(error){if(error.message==='Search expired; start a new search'||error.message==='Invalid cursor')return res.status(410).json({error:'Search expired; start a new search'});
   console.error('[SEMANTIX '+manifest.slug+']',error.message);
   if(onError){onError(error);if(fresh&&!res.headersSent)return next();}
   return res.status(503).json({error:'Search temporarily unavailable',retryable:true,metadata:{searchEngine:'semantix-'+manifest.slug}});}
 }
 return {
  manifest,
  search(req,res,next){if(!mine(req)||!enabled(req))return next();if(req.body.cursor!==undefined&&req.body.query!==undefined)return res.status(400).json({error:'Cursor cannot be combined with query'});
   const fresh=req.body.cursor===undefined,request=fresh?{query:req.body.query,limit:req.body.limit}:{cursor:req.body.cursor,limit:req.body.limit};return send(req,res,next,request,req.body.modern===true||req.body.modern==='true',fresh);},
  // GET /autocomplete — suggestions decided by this module's rules (spelling, linked terms, tags, hidden products,
  // stock policy, the tenant's functions), without a model call. Rows keep the shape the storefront already reads.
  // A query the module has nothing for, or any failure, falls through to the existing autocomplete.
  async autocomplete(req,res,next){if(!mine(req)||!enabled(req)||typeof search.suggest!=='function')return next();
   const query=typeof req.query.query==='string'?req.query.query.trim():'';if(query.length<2||query.length>300)return next();
   try{const db=await getDb(manifest.dbName),r=await search.suggest({collection:db.collection(req.store.products||manifest.collection||'products'),moduleStore:db.collection('semantix_module'),query,limit:Math.min(Math.max(parseInt(req.query.limit,10)||8,1),24),staff:staff(req)});
    if(!r.matches.length)return next();
    res.setHeader('X-Semantix-Tenant',manifest.slug+'@'+(r.revision??manifest.revision));if(staff(req))res.setHeader('Cache-Control','private, no-store');onServed();
    return res.json(r.matches.map(p=>{const {description,specifications,provenance,issues,badgeCandidates,...rest}=p,name=p.title??p.name;return {...rest,suggestion:name,name,source:'products',author:specifications?.author||rest.author||''};}));}
   catch(error){console.error('[SEMANTIX '+manifest.slug+'] autocomplete',error.message);if(onError)onError(error);return next();}
  },
  // Our own paging tokens are always served while the module is loaded, even if it was just switched off.
  loadMore(req,res,next){const token=req.query.token;if(typeof token!=='string'||!token.startsWith(manifest.tokenPrefix))return next();if(!mine(req))return res.status(400).json({error:'Invalid pagination token'});return send(req,res,next,{cursor:token.slice(manifest.tokenPrefix.length),limit:req.query.limit},true,false);}
 };
}

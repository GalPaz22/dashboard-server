import {createHash} from 'node:crypto';
import {refreshPermanentRules} from './experiments-hook.mjs';

// The dashboard sends only its authenticated store key. Saved rules and database
// ownership come from Mongo; request-supplied patches and database names are ignored.
export async function publishStoreRules({store,client}) {
 if(!store?.dbName||!store?.apiKey)throw Object.assign(Error('נדרשת חנות מחוברת'),{status:401});
 const rules=await refreshPermanentRules(client.db(store.dbName));
 const revision=createHash('sha256').update(JSON.stringify([...rules].sort((a,b)=>a.id.localeCompare(b.id)))).digest('hex');
 return {available:true,published:true,dbName:store.dbName,mode:'search-mongo',revision,propagationSeconds:15};
}
export function mountRulePublication(app,{getClient}) {
 const handle=async(req,res)=>{try{
  const result=await publishStoreRules({store:req.store,client:await getClient()});
  res.set('cache-control','no-store').json(result);
 }catch(error){res.status(error.status||503).json({error:error.status===401?error.message:'לא ניתן לאשר את הפעלת השינויים כרגע. השמירה נשמרת ואפשר לנסות שוב.'});}};
 app.get('/rules/publication',handle);
 app.post('/rules/publication',handle);
}

// Shopper wordings the published rules miss, settled before the search (27.12.2026). Everything else passes unchanged.
const KEYS=Object.fromEntries([...'שנבגקכעיןחלךצמםפ/רדאוה\'סטז'].map((h,i)=>[h,'abcdefghijklmnopqrstuvwxyz'[i]]));
const codesOf=new WeakMap();
// Every word with a letter and a digit in a sellable product's name: a57, ca114, mssl18.
function codes(products){
 let set=codesOf.get(products);
 if(!set){set=new Set();for(const p of products)if(p.hidden!==true)for(const w of String(p.title||p.name||'').toLowerCase().match(/[a-z]+\d+[a-z\d]*/g)||[])set.add(w);codesOf.set(products,set);}
 return set;
}
const OTHER=/אייפון|איפון|iphone|אייפד|איפד|ipad|טאב|tab(?![a-z])|שעון|watch|ווטש|מקבוק|macbook|pixel|פיקסל|xiaomi|שיאומי|redmi|רדמי/i;
export function shopperQuery(query,products=[]){
 let q=String(query??'');
 // "apple 18 pro" is the iPhone 18 Pro.
 if(!OTHER.test(q))q=q.replace(/(^|\s)(ל?)(?:אפל|apple)\s+(?=1[1-9](?:\s|e|$))/gi,'$1$2אייפון ');
 // The store files the thin iPhone under "אייפון אייר"; shoppers call it "17 air".
 if(!/אייפד|איפד|ipad|מקבוק|macbook/i.test(q))q=q.replace(/(^|\s)(ל?)(?:(?:אייפון|איפון|iphone)\s*)?17\s*(?:אייר|air)(?=\s|$)/gi,'$1$2אייפון אייר');
 // "24 ultra" exists only as a Galaxy S.
 if(!OTHER.test(q)&&!/גלקסי|galaxy|(^|\s)[לה]?(?:s|אס)\s*2\d/i.test(q))q=q.replace(/(^|\s)(ל?)(2[0-6])\s*(?:אולטרה|אולטרא|ultra)(?=\s|$)/gi,'$1$2גלקסי S$3 אולטרה');
 q=q.replace(/(^|\s)(?:smart|סמארט)\s+(?:tag|טאג)s?(?=\s|$)/gi,'$1smarttag2');
 // A model code typed with the Hebrew keyboard on (ש57 = a57), only when a product carries that code.
 return q.split(/(\s+)/).map(w=>{if(!/^[א-ת]{1,5}\d+[א-ת\d]*$/.test(w)||/^[לבוהמ]\d/.test(w))return w;const e=[...w].map(c=>KEYS[c]??c).join('');return codes(products).has(e)?e:w;}).join('');
}

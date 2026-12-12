import {normalize} from './engine/core/core.mjs';

// When every wine a search found is sold out (a shopper typed the name of a wine the store lists but cannot sell now),
// in-stock wines like it follow the sold-out ones, so the page never ends there. Similar = the same wine type (red stays
// red), then the same winery, shared grapes / region / style from the card, and a close price. Read from the catalog
// only: no model call, so it costs nothing in time.
const inStock=p=>!!p&&!p.hidden&&(p.stockStatus==='instock'||p.stockStatus==='onbackorder')&&Number(p.price)>0;
// Wine type tags ("יין אדום", "יין לבן", "יין רוזה"...): "יין" alone says nothing.
const typesOf=p=>(p.tags||[]).map(normalize).filter(t=>t.startsWith('יין ')&&t!=='יין');
const winery=p=>{const m=String(p.description||'').match(/(?:producer|manufacturer)\s*\/\s*winery\s*:\s*([^\n]+)/i);return m?normalize(m[1]).replace(/\s+winery$/,'').trim():'';};
// A gift box or a magnum is not a stand-in for one bottle, unless the sold-out wine is one too.
const FORMATS=[/מארז/,/מגנום|1\.5l|1\.5 ליטר/];
const formats=p=>{const t=normalize(p.title||p.name);return FORMATS.map(re=>re.test(t));};
const traits=p=>{const s=p.specifications||{};return new Set([...String(s.softCategory||'').split('·'),...String(s.keywords||'').split(',')].map(normalize).filter(t=>t.length>1));};

export function soldOutAlternatives(matches,products,{limit=8}={}){
 if(!matches?.length||matches.some(inStock))return [];
 const seeds=matches.slice(0,3).map(m=>products.find(p=>String(p.id)===String(m.id))||m),seed=seeds[0];
 const types=new Set(seeds.flatMap(typesOf)),wineries=new Set(seeds.map(winery).filter(Boolean)),wanted=new Set(seeds.flatMap(s=>[...traits(s)]));
 const seedFormats=seeds.map(formats).reduce((a,b)=>a.map((x,i)=>x||b[i]));
 const price=Number(seed.price)>0?Number(seed.price):null,taken=new Set(matches.map(m=>String(m.id))),titles=new Set(matches.map(m=>normalize(m.title||m.name)));
 const scored=[];
 for(const p of products){
  if(!inStock(p)||taken.has(String(p.id)))continue;
  if(formats(p).some((x,i)=>x&&!seedFormats[i]))continue;
  const pt=typesOf(p);if(types.size&&!pt.some(t=>types.has(t)))continue;
  let score=0;if(wineries.size&&wineries.has(winery(p)))score+=6;
  for(const t of traits(p))if(wanted.has(t))score+=1;
  if(price){const r=Number(p.price)/price;score+=r>=0.7&&r<=1.4?3:r>=0.5&&r<=2?1:-2;}
  if(score>=4)scored.push({p,score,gap:price?Math.abs(Number(p.price)-price):0});
 }
 scored.sort((a,b)=>b.score-a.score||a.gap-b.gap);
 const out=[];
 for(const {p} of scored){const t=normalize(p.title);if(titles.has(t))continue;titles.add(t);out.push({...p,matchQuality:'alternative',alternativeReason:'אזל במלאי: יין דומה שאפשר להזמין'});if(out.length>=limit)break;}
 return out;
}

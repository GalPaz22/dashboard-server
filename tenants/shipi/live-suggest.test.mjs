import test from 'node:test';
import assert from 'node:assert/strict';
import {stillSold} from './search.mjs';

const store=rows=>({find:q=>({toArray:async()=>rows.filter(r=>q.id.$in.includes(r.id))})});
const card=id=>({id:String(id),title:'סוללת גיבוי '+id,price:100,stockStatus:'instock'});
const rows=[{id:1,price:89,stockStatus:'instock',status:'publish'},{id:2,notInStore:true,stockStatus:'instock'},{id:3,hidden:true},{id:4,stock_status:'outofstock'},{id:5,catalog_visibility:'hidden'},{id:6,status:'draft'}];

test('suggestions leave out products the store removed, hid or sold out after the build',async()=>{
 const out=await stillSold(store(rows),[1,2,3,4,5,6,7].map(card));
 assert.deepEqual(out.map(p=>p.id),['1']);assert.equal(out[0].price,89);
});
test('staff still see sold-out products, not removed ones',async()=>{
 assert.deepEqual((await stillSold(store(rows),[1,2,4].map(card),true)).map(p=>p.id),['1','4']);
});
test('a failed read keeps the list',async()=>{
 const broken={find:()=>({toArray:async()=>{throw Error('down');}})};
 assert.equal((await stillSold(broken,[card(1),card(2)])).length,2);
});

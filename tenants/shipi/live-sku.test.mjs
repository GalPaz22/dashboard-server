import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeLive} from './search.mjs';

const row=(id,sku)=>({id,name:'כיסוי '+id,sku,url:'https://example.test/'+id,price:10,stockStatus:'instock',status:'publish',categories:['כיסויים']});
const profile={"badgeCandidates":{},"productTypes":{},"typeFrom":"title","colors":{},"finishes":{}};

test('a product added after the edition keeps its barcode',()=>{
 const [p]=mergeLive([],[row(1,'7290120609341')],profile,'t');
 assert.equal(p.sku,'7290120609341');
});
test('the store row decides the SKU of an edition card, and an empty one keeps the card value',()=>{
 const cards=[{id:'1',title:'א',sku:'old'},{id:'2',title:'ב',sku:'kept'},{id:'3',title:'ג'}];
 const out=mergeLive(cards,[row(1,'new'),row(2,''),row(3,'added')],profile,'t');
 assert.deepEqual(out.map(p=>p.sku),['new','kept','added']);
});

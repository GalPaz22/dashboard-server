import test from 'node:test';
import assert from 'node:assert/strict';
import {soldOutAlternatives} from './alternatives.mjs';

const wine=(id,title,price,{stock='instock',type='יין אדום',winery='Castel',traits='ישראל · אדום · מרלו',hidden=false}={})=>
 ({id:String(id),title,price,stockStatus:stock,hidden,tags:[type,'יין'],description:`Volume: 750 mL\nProducer / Winery: ${winery}\n`,specifications:{softCategory:traits}});

const catalog=[
 wine(1,'פטיט קסטל',129,{stock:'outofstock'}),
 wine(2,'קסטל רזיאל',155),
 wine(3,'לה וי קסטל אדום',82),
 wine(4,'שרדונה C קסטל',155,{type:'יין לבן'}),
 wine(5,'מארז זוגי לה וי קסטל',155),
 wine(6,'קסטל מגנום',300),
 wine(7,'קסטל ישן',120,{hidden:true}),
 wine(8,'מרלו גליל',125,{winery:'Galil',traits:'ישראל · אדום · מרלו'}),
 wine(9,'ריוחה',130,{winery:'Campo',traits:'ספרד · אדום · טמפרניו'}),
];

test('a sold-out wine is followed by in-stock wines of its type, its winery first', () => {
 const alts=soldOutAlternatives([catalog[0]],catalog);
 assert.deepEqual(alts.map(p=>p.id),['2','3','8','9']);
 assert.ok(alts.every(p=>p.matchQuality==='alternative'));
});

test('no alternatives while any found wine is in stock, or nothing was found', () => {
 assert.deepEqual(soldOutAlternatives([catalog[0],catalog[1]],catalog),[]);
 assert.deepEqual(soldOutAlternatives([],catalog),[]);
});

test('a sold-out box may be followed by boxes', () => {
 const box=wine(10,'מארז קסטל',285,{stock:'outofstock'});
 assert.ok(soldOutAlternatives([box],[box,...catalog]).some(p=>p.id==='5'));
});

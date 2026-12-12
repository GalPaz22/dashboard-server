import test from 'node:test';
import assert from 'node:assert/strict';
import {looksLikeGarminSku} from './concierge.mjs';
import {decideTrigger} from '../../concierge.mjs';

test('part numbers are recognised; model names and plain numbers are not',()=>{
  for(const q of ['010-04337-41H','010-03199-40H','010-02980-03',' 010-04337-41h ','020-00336-00H'])assert.equal(looksLikeGarminSku(q),true,q);
  for(const q of ['Forerunner 970','RS210','HRM-600','Fenix-8','255','Garmin Forerunner 970','010 04337 41H','שעון'])assert.equal(looksLikeGarminSku(q),false,q);
});

test('a Garmin part number never opens the concierge, even with nothing found; other stores are unaffected',async()=>{
  assert.equal(await decideTrigger({payload:[],query:'010-04337-41H',store:{dbName:'garmin'},ctx:{}}),null);
  assert.equal((await decideTrigger({payload:[],query:'010-04337-41H',store:{dbName:'other'},ctx:{}}))?.reason,'no_results');
  assert.equal((await decideTrigger({payload:[],query:'Forerunner 970',store:{dbName:'garmin'},ctx:{}}))?.reason,'no_results');
});

test('the concierge only offers products a shopper can open and buy',async()=>{
  const {offeredToShoppers}=await import('../../concierge.mjs');
  const base={id:'1',name:'Instinct 3',price:1699,status:'publish',catalog_visibility:'visible',stockStatus:'instock'};
  assert.equal(offeredToShoppers(base),true);
  assert.equal(offeredToShoppers({id:'2',name:'no Woo fields',price:99}),true);
  assert.equal(offeredToShoppers({id:'3',name:'no price field'}),true);
  for(const p of [{...base,status:'private'},{...base,status:'DRAFT'},{...base,catalog_visibility:'hidden'},{...base,price:0},{...base,price:'0'},{...base,hidden:true},null])
    assert.equal(offeredToShoppers(p),false,JSON.stringify(p));
});

test('Garmin instructions carry the square watch, same-kind alternatives and service questions; other stores get none',async()=>{
  const {garminConciergeInstructions}=await import('./concierge.mjs');
  const text=garminConciergeInstructions({dbName:'garmin'});
  for(const must of ['Venu X1','שעון במקום שעון','BuyMe','Titanium'])assert.ok(text.includes(must),must);
  assert.equal(garminConciergeInstructions({dbName:'steimatzky'}),'');
});

test('the Garmin prompt says what to search before claiming the store lacks something', async () => {
  const {buildSystemPrompt} = await import('../../concierge.mjs');
  const prompt = buildSystemPrompt({dbName: 'garmin'});
  for (const rule of ['Cadence Sensor', 'לא נמכר כרגע באתר', 'QuickFit 26', 'גלישת רוח']) assert.match(prompt, new RegExp(rule));
});

test('a service search is told apart from a product search', async () => {
  const {looksLikeGarminServiceQuery, garminServiceOpening} = await import('./concierge.mjs');
  for (const q of ['טרייד אין', 'Trade in', 'trade-in', 'החלפת סוללה', 'עדכון שעון', 'Nuro brave', 'אחריות', 'שובר BuyMe']) assert.equal(looksLikeGarminServiceQuery(q), true, q);
  for (const q of ['שעון בהנחה', 'fenix 8', 'רצועת דופק', 'מטען לשעון', 'שעון לריצה', '']) assert.equal(looksLikeGarminServiceQuery(q), false, q);
  assert.match(garminServiceOpening('טרייד אין'), /אל תאמר שהשירות אינו קיים/);
});

test('fenix and vivoactive are literal hits on fēnix and vívoactive: the chat stays closed', async () => {
  const hit = (name) => [{id: '1', name, stockStatus: 'instock'}];
  assert.equal(await decideTrigger({payload: hit('שעון ספורט fēnix® 8 – 47mm AMOLED'), query: 'Fenix 8 47mm', store: {dbName: 'garmin'}, ctx: {}}), null);
  assert.equal(await decideTrigger({payload: hit('שעון ספורט - vívoactive® 6 שחור'), query: 'Garmin Vivoactive 6', store: {dbName: 'garmin'}, ctx: {}}), null);
});

test('manuals and service tracking are service searches', async () => {
  const {looksLikeGarminServiceQuery} = await import('./concierge.mjs');
  for (const q of ['חוברת הדרכה בעברית לשעון גרמן פרו פניקס 9', 'הוראות הפעלה לשעוני GARMIN', 'מדריך למשתמש', 'מעקב שירות']) assert.equal(looksLikeGarminServiceQuery(q), true, q);
  for (const q of ['מעקב שינה', 'שעון עם מדריך אימונים', 'T2885']) assert.equal(looksLikeGarminServiceQuery(q), false, q);
});

test('a part number without hyphens is matched against the sku; model names are not', async () => {
  const {partNumberPattern} = await import('../../concierge.mjs');
  assert.equal(partNumberPattern('T2885').test('T2885'), true);
  assert.equal(partNumberPattern('t2885').test('010-13308-00H'), false);
  assert.equal(partNumberPattern('180001H').test('010-01800-01H'), true);
  assert.equal(partNumberPattern('0100264514H').test('010-02645-14H'), true);
  assert.equal(partNumberPattern('02645-14H').test('010-02645-14H'), true); // the ending alone
  for (const q of ['fenix6', '40mm', '245', 'Forerunner 970', 'HRM-600', 'שעון 12345', '']) assert.equal(partNumberPattern(q), null, q);
});

test('a model that goes silent is cut: cards already shown close the turn, otherwise one retry', async () => {
  process.env.CONCIERGE_MODEL_STALL_MS = '40';
  const {runAgent} = await import('../../concierge.mjs?stall');
  const silent = (config) => (async function* () { await new Promise((_, reject) => config.abortSignal.addEventListener('abort', () => reject(new Error('This operation was aborted')))); })();
  const answer = () => (async function* () { yield {candidates: [{finishReason: 'STOP', content: {parts: [{text: 'אין לי את המידע הזה.'}]}}]}; })();
  let calls = 0;
  const client = {models: {generateContentStream: async ({config}) => (++calls === 1 ? silent(config) : answer())}};
  const events = [];
  const result = await runAgent({messages: [{role: 'user', parts: [{text: 'אחריות'}]}], ctx: {store: {dbName: 'garmin'}, deps: {}}, onEvent: e => events.push(e), modelClient: client});
  assert.equal(calls, 2);
  assert.equal(result.stopped, 'STOP');
  assert.equal(events.filter(e => e.type === 'text').map(e => e.text).join(''), 'אין לי את המידע הזה.');
});

test('Garmin instructions cover the cheapest-product question, part numbers and what the concierge cannot do',async()=>{
  const {garminConciergeInstructions}=await import('./concierge.mjs');
  const text=garminConciergeInstructions({dbName:'garmin'});
  for(const must of ['price_asc','מק"ט','Elevate Gen 5','אינך יכול לבדוק מתי מוצר יחזור','אל תכתוב "לצד סדרת','"פיניקס" = fēnix'.replace('"פיניקס"','"פניקס" ו"פיניקס"')])assert.ok(text.includes(must),must);
});

test('compare_products lines up the store specs, keeps sold-out models and skips products off sale', async () => {
  const {compareProducts} = await import('../../concierge.mjs');
  const attr = (name, value) => ({name, options: [value]});
  const docs = [
    {id: 1, name: 'Forerunner® 570 - Black| 42mm', price: 2399, stockStatus: 'instock', status: 'publish', attributes: [attr('משקל', '42 גרם'), attr('זמן סוללה - שעון חכם', 'עד 10 ימים')]},
    {id: 2, name: 'Forerunner® 965 | 47mm', price: 2499, stockStatus: 'outofstock', status: 'publish', attributes: [attr('משקל', '53 גרם'), attr('זמן סוללה - שעון חכם', 'עד 23 ימים')]},
    {id: 3, name: 'Forerunner® 965 | Whitestone', price: 2499, stockStatus: 'instock', status: 'draft', attributes: []},
  ];
  const matches = (doc, q) => q.$or ? q.$or.some((c) => (c.id !== undefined && c.id === doc.id) || (c.ItemID !== undefined && c.ItemID === doc.ItemID)) : q.name ? q.name.test(doc.name) : true;
  const collection = {find: (q) => ({limit() { return this; }, toArray: async () => docs.filter((d) => matches(d, q))})};
  const ctx = {store: {dbName: 'garmin', products: 'products'}, deps: {getMongoClient: async () => ({db: () => ({collection: () => collection})})}};
  const result = await compareProducts({product_ids: ['1', '2', '3']}, ctx);
  assert.deepEqual(result.compared.map((p) => [p.product_id, p.in_stock]), [['1', true], ['2', false]]);
  assert.ok(result.differences.some((r) => r.label === 'סוללה במצב שעון חכם' && r.values[1] === 'עד 23 ימים'));
  assert.equal(ctx.comparison.rows.find((r) => r.key === 'battery_smart').best, 1);
  assert.match((await compareProducts({product_ids: ['1']}, ctx)).error, /2 ל-4/);
  assert.match((await compareProducts({product_ids: ['1', '2']}, {...ctx, store: {dbName: 'steimatzky'}})).error, /אין בחנות/);
});

test('plain series searches in Hebrew spellings keep the chat closed when something is in stock', async () => {
  const shown = [{id: '1', name: 'שעון ספורט Forerunner® 970', stockStatus: 'instock'}];
  for (const query of ['פוראנר', 'פיניקס 8', 'פניקס', 'ויוואקטיב 6', 'garmin venu'])
    assert.equal(await decideTrigger({payload: shown, query, store: {dbName: 'garmin'}, ctx: {}}), null, query);
  // Nothing found for a series still gets the chat; other stores are unaffected.
  assert.equal((await decideTrigger({payload: [], query: 'פוראנר', store: {dbName: 'garmin'}, ctx: {}}))?.reason, 'no_results');
});

test('the Garmin instructions carry the November sale rules', async () => {
  const {garminConciergeInstructions} = await import('./concierge.mjs');
  const text = garminConciergeInstructions({dbName: 'garmin'});
  assert.match(text, /מבצעי נובמבר/);
  assert.match(text, /on_sale: true/);
  assert.equal(garminConciergeInstructions({dbName: 'other'}), '');
});

test('a bare watch-band query is a replacement band, not a heart-rate strap; other queries are untouched',async()=>{
  const {garminWatchBandQuery,garminConciergeInstructions}=await import('./concierge.mjs');
  for(const q of ['רצועה לשעון','רצועה','רצועות','רצועה להחלפה','רצועה חלופית לשעון','רצועה לשעון גארמין','watch band'])assert.equal(garminWatchBandQuery(q),true,q);
  for(const q of ['רצועת דופק','רצועה Quick Release 20 מ"מ','רצועה ל-Forerunner 265','רצועת ניטור שינה','שעון','רצועה לשעון fenix 8',''])assert.equal(garminWatchBandQuery(q),false,q);
  const text=garminConciergeInstructions({dbName:'garmin'});
  for(const must of ['רצועה לשעון (רצועת החלפה)','QuickFit Watch Bands','HRM'])assert.ok(text.includes(must),must);
});

test('a band search for a named watch offers only the widths that fit, and says when none is on the shelf', async () => {
  const {searchCatalog} = await import('../../concierge.mjs');
  const band = (id, name, stockStatus = 'instock') => ({_id: id, id, name, price: 149, status: 'publish', stockStatus, category: ['רצועות לשעון גרמין']});
  const rows = [band('18', 'רצועה Quick Release Bands (18 mm)'), band('20', 'רצועה Quick Release Bands (20 mm)'), band('22', 'רצועה Quick Release Bands (22 mm)', 'outofstock')];
  const collection = {find: () => ({limit: () => ({toArray: async () => rows})})};
  const ctx = (message) => ({store: {dbName: 'garmin', products: 'products'}, message, trigger: {}, deps: {getMongoClient: async () => ({db: () => ({collection: () => collection})})}});
  // The model searches by product line; the watch comes from the shopper's sentence.
  const found = await searchCatalog({query: 'Quick Release Bands'}, ctx('איזו רצועה מתאימה לשעון Venu 4 שלי?'));
  assert.deepEqual(found.products.map((p) => p.product_id), ['18']);
  assert.match(found.note, /22mm/);
  const asked = ctx('רצועה ל Venu 4 45');
  const none = await searchCatalog({query: 'Venu 4 45 band'}, asked);
  assert.deepEqual(none.products, []);
  assert.equal(asked.noFittingStock, true);
});

test('the Garmin prompt covers feature searches, QuickFit 20, models not found and ordering', async () => {
  const {garminConciergeInstructions} = await import('./concierge.mjs');
  const text = garminConciergeInstructions({dbName: 'garmin'});
  for (const must of ['חיפוש לפי תכונה', 'sort: price_asc לפני שאתה עונה', 'Venu 4, Forerunner 970', 'QuickFit קיימות ברוחב 20, 22 ו-26', 'לא נמכר כרגע באתר', 'להוסיף לסל ולהמשיך להזמנה'])
    assert.ok(text.includes(must), must);
});

test('the Garmin concierge may recommend sold-out models and answer about models the store does not sell', async () => {
  const {buildSystemPrompt} = await import('../../concierge.mjs');
  const garmin = buildSystemPrompt({dbName: 'garmin'});
  assert.match(garmin, /שירות מעל הכל/);
  assert.match(garmin, /מוצר שאזל מותר להמליץ עליו/);
  assert.match(garmin, /Forerunner 255/);
  assert.doesNotMatch(garmin, /המלץ רק על מוצרים שנמצאים במלאי/);
  // Other stores keep the in-stock rule.
  const other = buildSystemPrompt({dbName: 'beautics'});
  assert.match(other, /המלץ רק על מוצרים שנמצאים במלאי/);
  assert.doesNotMatch(other, /שירות מעל הכל/);
});

test('ids, stage directions, stray fragments and comma-broken prices leave the reply (Garmin 7–8.12)', async () => {
  const {dropLeaks} = await import('../../concierge.mjs');
  const shown = [{product_id: '86353', name: 'Approach® R10', price: 2199}, {product_id: '5672', name: 'fēnix® 7X Pro', price: 3249}, {product_id: '1001', name: 'רצועה QuickFit® 22', price: 199}];
  assert.equal(dropLeaks('איזה דגם? - Approach® R10 (86353)\n- fēnix® 7X Pro (5672)', shown), 'איזה דגם? - Approach® R10\n- fēnix® 7X Pro');
  assert.equal(dropLeaks('תרצה שעונים נוספים? מזהה מוצר:', shown), 'תרצה שעונים נוספים?');
  assert.equal(dropLeaks('הנה מבחר רחב.\n\n(מציג את המוצרים שנמצאו)', shown), 'הנה מבחר רחב.');
  assert.equal(dropLeaks('איזה סגנון חשוב לך?\n\nikt', shown), 'איזה סגנון חשוב לך?');
  assert.equal(dropLeaks('רצועת החלפה ב-₪1,99.', shown), 'רצועת החלפה ב-₪199.');
  // Untouched: real prices, product names, a size in parentheses, an unknown number.
  for (const keep of ['Forerunner 970 ב-₪3,049.', 'fēnix 8 (47 מ"מ) ב-₪3,899', 'מק"ט (12345) לא נמצא', 'איזה דגם?\nLily', 'Venu 4 ב-₪1,84'])
    assert.equal(dropLeaks(keep, shown), keep, keep);
});

test('the Garmin prompt covers series-only band widths, outdoor replacements and kids', async () => {
  const {garminConciergeInstructions} = await import('./concierge.mjs');
  const text = garminConciergeInstructions({dbName: 'garmin'});
  for (const must of ['vívoactive 4S', 'Venu Sq ו-Venu 2 Plus', 'אל תקבע רוחב', 'שעון שטח או אולטרה שאזל', 'vívofit jr.', 'אל תאמר שגארמין לא מייצרת שעונים או צמידים לילדים'])
    assert.ok(text.includes(must), must);
});

// 10.12 conversations
test('a sold-out outdoor watch gets outdoor watches in stock, nearest price first, no bands or Venu', async () => {
  const {pickGarminOutdoorWatches, looksLikeGarminServiceQuery} = await import('./concierge.mjs');
  const fenix = [
    {product_id: 'f9', name: 'fēnix® 9 | 47mm', price: 4399, in_stock: true},
    {product_id: 'f8', name: 'שעון ספורט fēnix® 8 – 47mm AMOLED', price: 3899, in_stock: true},
    {product_id: 'b', name: 'רצועה QuickFit® 22 fēnix', price: 199, in_stock: true},
  ];
  const instinct = [
    {product_id: 'i0', name: 'Instinct® 3 – 45 mm, Solar Black', price: 0, in_stock: true},
    {product_id: 'i3', name: 'Instinct® 3 Solar | 50mm Black', price: 1699, in_stock: true},
  ];
  const enduro = [{product_id: 'e4', name: 'Enduro™ 4', price: 3949, in_stock: false}, {product_id: 'v', name: 'Venu® 4 (45mm)', price: 2250, in_stock: true}];
  const picked = pickGarminOutdoorWatches([fenix, instinct, enduro], {sourceId: 'e4', sourcePrice: 3949, limit: 8});
  assert.deepEqual(picked.map(p => p.product_id), ['f8', 'i3', 'f9']);
  assert.ok(looksLikeGarminServiceQuery('כרטיס חבר'));
  assert.ok(looksLikeGarminServiceQuery('מועדון לקוחות'));
  assert.ok(!looksLikeGarminServiceQuery('Enduro'));
});

test('card-id lists, "(דגם 92762)" and order offers leave the reply (Garmin 11.12)', async () => {
  const {dropLeaks, dropPlanning, dropOrderOffers} = await import('../../concierge.mjs');
  const shown = [{product_id: '92840', name: 'fēnix® 9 Pro inReach Solar', price: 5549}, {product_id: '92762', name: 'fēnix® 9 Pro inReach', price: 5549}];
  const leaked = 'הדגם אזל כרגע.\n\nכחלופה, fēnix® 9 Pro inReach (דגם 92762) ב-₪5,549.\n\nוודא להציג את הכרטיסים הנכונים:\n- 92840 (הדגם שאזל)\n- 92762 (החלופה שבמלאי)';
  assert.equal(dropPlanning(dropLeaks(leaked, shown)), 'הדגם אזל כרגע. כחלופה, fēnix® 9 Pro inReach ב-₪5,549.');
  assert.equal(dropOrderOffers('Lily 2 Active ב-₪1,549. תרצה שנמשיך להזמנה או יש לך שאלה נוספת על השעון?'), 'Lily 2 Active ב-₪1,549. יש לך שאלה נוספת על השעון?');
  assert.equal(dropOrderOffers('זמין במבצע. תרצה שנמשיך להזמנה?'), 'זמין במבצע.');
  for (const keep of ['ההזמנה נשלחת תוך 3 ימי עסקים.', 'איזה צבע תעדיף?', 'fēnix 8 ב-₪3,899 (47 מ"מ).']) assert.equal(dropOrderOffers(keep), keep, keep);
});

test('reply buttons never offer ordering or navigation', async () => {
  const {cleanFollowups} = await import('./followups.mjs');
  assert.deepEqual(cleanFollowups(['מעבר להזמנה', 'מה חיי הסוללה?', 'מעבר לדף הבית', 'יש בצבע אחר?'], {shownCount: 1}), ['מה חיי הסוללה?', 'יש בצבע אחר?']);
});

test('the Garmin prompt never claims Hebrew on every watch', async () => {
  const {garminConciergeInstructions} = await import('./concierge.mjs');
  const text = garminConciergeInstructions({dbName: 'garmin'});
  for (const must of ['עברית מלאה במכשיר ובאפליקציה', 'לעולם אל תאמר ש"כל שעוני Garmin תומכים בעברית"', 'קרא ל-get_product']) assert.ok(text.includes(must), must);
});

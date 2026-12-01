// How a Garmin search and a product title are read as words (01.12.2026 review of the 600 most-searched queries).
// Shoppers type series names in Hebrew, misspelled, glued to the model number or after the brand: "פניקס 6", "phenix 8",
// "אינדורו", "forerunner55", "hrm600", "גרמין פניקס 8" found nothing or only alternatives. The catalog names every
// series in English, so a search is read as the catalog's own words before the engine sees it.
import { normalize } from '../garmin-semantix/engine/core/core.mjs';

// Series and product lines as the catalog titles name them, with the spellings shoppers use.
export const SERIES = {
  venu: /^(venu|venus|venue|vanue|veno|וניו|ווניו|ונו)$/,
  forerunner: /^(forerunner|forunner|forrunner|foruner|forruner|forner|פוראנר|פורראנר|פוררנר|פורנר|פורארנר)$/,
  fenix: /^(fenix|phenix|phoenix|fenics|פניקס|פיניקס|פנקס|פינקס)$/,
  vivoactive: /^(vivoactive|vivoactiv|ויוואקטיב|ויואקטיב|וויוואקטיב|וויואקטיב)$/,
  instinct: /^(instinct|instict|instint|אינסטינקט|אינסטיקט|אינסטנקט)$/,
  enduro: /^(enduro|אנדורו|אינדורו|אנדרו)$/, epix: /^(epix|אפיקס)$/, marq: /^(marq|מארק)$/, tactix: /^(tactix|טקטיקס)$/,
  quatix: /^(quatix|קוואטיקס|קואטיקס)$/, lily: /^(lily|lili|לילי)$/, approach: /^(approach|אפרוץ)$/,
  descent: /^(descent|decent|דיסנט|דסנט)$/, edge: /^(edge|אדג|אדג׳|אדג')$/, inreach: /^(inreach|אינריץ)$/, tacx: /^(tacx|טאקס)$/,
  index: /^(index|אינדקס)$/, varia: /^(varia|וריה|ואריה)$/, hrm: /^(hrm)$/, cirqa: /^(cirqa|circa|cirqua|סירקה)$/,
  vivosmart: /^(vivosmart)$/, vivofit: /^(vivofit)$/, rally: /^(rally)$/,
};
export const seriesOf = (word) => Object.keys(SERIES).find((s) => SERIES[s].test(word)) || null;
const BRAND = /^(garmin|גרמין|גארמין|גרמן|גרמינ)$/;

/** The words of a product title: the engine's normalized text, with a series name glued to its number split ("edge540"). */
export const titleWords = (title) => normalize(title).replace(/([a-z]{3,})(\d)/g, '$1 $2').split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** The words of a search, in the catalog's spelling. */
export function queryWords(query) {
  const text = normalize(query).replace(/[|./+_*#,()-]/g, ' ')
    .replace(/(^| )(vivo|ויוו|וויוו) ?6(?= |$)/g, '$1vivoactive 6')
    .replace(/vivo ?activ(e)?/g, 'vivoactive').replace(/(^| )וו?יוו אקטיב(?= |$)/g, '$1vivoactive')
    .replace(/(^| )(for|4) ?runner(?= |$)/g, '$1forerunner').replace(/(^| )in reach(?= |$)/g, '$1inreach')
    .replace(/([a-z]{3,})(\d)/g, '$1 $2');
  const words = text.split(/\s+/).filter(Boolean).map((w) => {
    if (seriesOf(w)) return seriesOf(w);
    // "לפניקס", "הפניקס": a Hebrew prefix letter glued to the series name.
    if (/^[לבהו]/.test(w) && seriesOf(w.slice(1))) return seriesOf(w.slice(1));
    return w;
  });
  const rest = words.filter((w) => !BRAND.test(w));
  return rest.length ? rest : words;
}
export const canonicalQuery = (query) => queryWords(query).join(' ');

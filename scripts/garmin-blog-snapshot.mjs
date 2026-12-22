// Rewrites tenants/garmin/blog.snapshot.json from the store's blog: node scripts/garmin-blog-snapshot.mjs
import { writeFileSync } from 'node:fs';
import { createBlog } from '../tenants/garmin/blog.mjs';

const blog = createBlog({ snapshot: () => [] });
await blog.refresh();
const articles = blog.articles();
if (!articles.length) throw Error('no articles were read; the snapshot was left as it was');
writeFileSync(new URL('../tenants/garmin/blog.snapshot.json', import.meta.url), JSON.stringify(articles, null, 1) + '\n');
console.log(`${articles.length} articles`);

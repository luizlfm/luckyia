// Copia ionic-app/www para site/dist sem as vozes (60 MB cada; o site baixa do Hugging Face).
import { cpSync, rmSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
const here = new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const www = join(here, '..', 'ionic-app', 'www');
const dist = join(here, 'dist');
rmSync(dist, { recursive: true, force: true });
cpSync(www, dist, { recursive: true, filter: (src) => !/[\\/]voices([\\/]|$)/.test(src.slice(www.length)) });
writeFileSync(join(dist, '_headers'), [
  '/index.html', '  Cache-Control: no-cache',
  '/', '  Cache-Control: no-cache',
  '/*.js', '  Cache-Control: public, max-age=31536000, immutable',
  '/*.css', '  Cache-Control: public, max-age=31536000, immutable', '',
].join('\n'));
let files = 0, big = 0;
const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); const s = statSync(p); if (s.isDirectory()) walk(p); else { files++; if (s.size > 25 * 1024 * 1024) big++; } } };
walk(dist);
console.log(`site/dist: ${files} arquivos, ${big} acima de 25 MB`);
if (big) process.exit(1);

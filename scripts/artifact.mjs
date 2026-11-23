// Turns the Vite build into one self-contained HTML fragment for publishing
// as a claude.ai Artifact (the host supplies <html>/<head>/<body>).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dist = new URL('../dist/', import.meta.url).pathname;
let html = readFileSync(join(dist, 'index.html'), 'utf8');

const css = [...html.matchAll(/<link rel="stylesheet"[^>]*href="\.\/(assets\/[^"]+\.css)"[^>]*>/g)];
const js = [...html.matchAll(/<script type="module"[^>]*src="\.\/(assets\/[^"]+\.js)"[^>]*><\/script>/g)];
for (const m of css) html = html.replace(m[0], `<style>${readFileSync(join(dist, m[1]), 'utf8')}</style>`);
for (const m of js) {
  const code = readFileSync(join(dist, m[1]), 'utf8').replaceAll('</script', '<\\/script');
  html = html.replace(m[0], '');
  html = html.replace('</body>', `<script type="module">${code}</script></body>`);
}
html = html
  .replace(/<!doctype html>/i, '')
  .replace(/<\/?html[^>]*>/g, '')
  .replace(/<\/?head>/g, '')
  .replace(/<\/?body>/g, '')
  .replace(/<meta (charset|name="viewport")[^>]*>/g, '');
writeFileSync(join(dist, 'watershed.html'), html.trim() + '\n');
console.log(`wrote dist/watershed.html (${(html.length / 1024).toFixed(0)} KB)`);

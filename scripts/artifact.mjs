// Turns the Vite build into one self-contained HTML fragment for publishing
// as a claude.ai Artifact (the host supplies <html>/<head>/<body>).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dist = new URL('../dist/', import.meta.url).pathname;
let html = readFileSync(join(dist, 'index.html'), 'utf8');

// Strip the document skeleton first, while the HTML holds only markup, so the
// regexes never touch the bundled code inlined below.
html = html
  .replace(/<!doctype html>/i, '')
  .replace(/<\/?html[^>]*>/g, '')
  .replace(/<\/?head>/g, '')
  .replace(/<body>/g, '')
  .replace(/<meta (charset|name="viewport")[^>]*>/g, '');

const css = [...html.matchAll(/<link rel="stylesheet"[^>]*href="\.\/(assets\/[^"]+\.css)"[^>]*>/g)];
const js = [...html.matchAll(/<script type="module"[^>]*src="\.\/(assets\/[^"]+\.js)"[^>]*><\/script>/g)];
// Replacer functions, not strings: bundled code contains `$&`-style sequences
// that String.replace would otherwise expand.
for (const m of css) html = html.replace(m[0], () => `<style>${readFileSync(join(dist, m[1]), 'utf8')}</style>`);
for (const m of js) html = html.replace(m[0], '');
html = html.replace('</body>', '');
for (const m of js) {
  const code = readFileSync(join(dist, m[1]), 'utf8').replaceAll('</script', '<\\/script');
  html = html.trimEnd() + `\n<script type="module">${code}</script>`;
}
writeFileSync(join(dist, 'watershed.html'), html.trim() + '\n');

// A copy wrapped the way the host wraps it, for checking locally (vite preview → /check/).
const skeleton = (body) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">` +
  `<style>:root{color-scheme:light;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)}body{margin:0;font:14px system-ui}img{max-width:100%}[hidden]{display:none!important}</style>` +
  `</head><body>${body}</body></html>`;
import('node:fs').then(({ mkdirSync }) => {
  mkdirSync(join(dist, 'check'), { recursive: true });
  writeFileSync(join(dist, 'check', 'index.html'), skeleton(html));
});
console.log(`wrote dist/watershed.html (${(html.length / 1024).toFixed(0)} KB) and dist/check/index.html`);

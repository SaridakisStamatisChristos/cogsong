// Folds the `single` build into one self-contained dist-single/cogsong.html.
import { readFile, writeFile } from 'node:fs/promises';

const dir = new URL('../dist-single/', import.meta.url);
let html = await readFile(new URL('index.html', dir), 'utf8');

async function fold(pattern, wrap) {
  const found = html.match(pattern);
  if (!found) throw new Error(`nothing matches ${pattern}`);
  const text = await readFile(new URL(found[1], dir), 'utf8');
  // Functions as replacements, so `$&` in the code stays as it is.
  return [found[0], wrap(text)];
}
const [cssTag, css] = await fold(/<link rel="stylesheet"[^>]*href="\.\/([^"]+)"[^>]*>/, (t) => `<style>${t}</style>`);
const [jsTag, js] = await fold(/<script type="module"[^>]*src="\.\/([^"]+)"[^>]*><\/script>/, (t) => {
  return `<script type="module">${t.replace(/<\/script/gi, '<\\/script')}</script>`;
});
html = html.replace(cssTag, () => css).replace(jsTag, () => '').replace('</body>', () => `${js}</body>`);
if (/(?:src|href)="\.\//.test(html)) throw new Error('something is still outside the file');
await writeFile(new URL('cogsong.html', dir), html);
console.log(`dist-single/cogsong.html  ${(html.length / 1024).toFixed(0)} kB`);

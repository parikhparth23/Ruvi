// node scripts/build-site.mjs <output-directory> [public-https-url]
// The public URL can include a path prefix. Omit it for a portable offline copy.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const [, , destination, publicUrl] = process.argv;
if (!destination) throw new Error('Usage: node scripts/build-site.mjs <output-directory> [public-https-url]');
const output = path.resolve(destination);
const source = path.join(root, 'site');
if (output === root || output === source || output.startsWith(source + path.sep)) {
  throw new Error('Choose a separate output directory outside site/.');
}

let html = fs.readFileSync(path.join(source, 'index.html'), 'utf8');
if (publicUrl) {
  const base = new URL(publicUrl);
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
    throw new Error('Use an HTTPS site URL without credentials, query or fragment.');
  }
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  const url = base.href.replaceAll('&', '&amp;');
  html = html.replace('<meta property="og:type"', '<link rel="canonical" href="' + url + '" />\n' +
    '<meta property="og:url" content="' + url + '" />\n<meta property="og:type"');
  html = html.replaceAll('content="media/ruvi-social.png"', 'content="' + url + 'media/ruvi-social.png"');
}

fs.mkdirSync(output, { recursive: true });
fs.copyFileSync(path.join(source, 'favicon.ico'), path.join(output, 'favicon.ico'));
fs.cpSync(path.join(source, 'media'), path.join(output, 'media'), { recursive: true });
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(output, 'LICENSE'));

// Package the guides with the site so readers do not need repository access.
const guides = new Set();
html = html.replace(/(?:href="#docs" )?data-guide="((?:docs\/)?[\w-]+\.md)"/g, (_, file) => {
  guides.add(file);
  return 'href="media/guides/' + file + '" download';
});
for (const file of guides) {
  const target = path.join(output, 'media', 'guides', file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(root, file), target);
}
html = html.replace('Find these guides in the <code>docs/</code> directory of the RUVI project.',
  'Select a guide to download its Markdown file.');
fs.writeFileSync(path.join(output, 'index.html'), html);

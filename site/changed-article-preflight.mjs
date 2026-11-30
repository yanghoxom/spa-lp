import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPublication, parsePublicationBatch } from './publishing-preflight.mjs';

export function changedArticleEntries({ root = process.cwd(), base, head = 'HEAD' }) {
  if (!/^[a-f0-9]{40,64}$/.test(base || '') || /^0+$/.test(base)) {
    throw new Error('SEO_BASE_SHA must identify the previous push or pull-request base commit');
  }
  if (head !== 'HEAD' && !/^[a-f0-9]{40,64}$/.test(head)) throw new Error('Invalid head commit');
  const changed = execFileSync('git', ['diff', '--name-status', '--diff-filter=AMR', '-z', base, head, '--', 'content/articles/'], { cwd: root, encoding: 'utf8' }).split('\0');
  const articles = [];
  for (let index = 0; index < changed.length - 1;) {
    const status = changed[index++];
    let file = changed[index++];
    if (status.startsWith('R')) file = changed[index++];
    if (/^content\/articles\/[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(file)) articles.push({ article: file, mode: status === 'A' ? 'publish' : 'update' });
  }
  return articles;
}

export function changedArticlePaths(options) { return changedArticleEntries(options).map(entry => entry.article); }

export function checkChangedArticles(options) {
  const articles = changedArticleEntries(options);
  const trailers = execFileSync('git', [
    'log', '--format=%(trailers:key=Publication-Batch,unfold=true)',
    options.base + '..' + (options.head || 'HEAD')
  ], { cwd: options.root, encoding: 'utf8' }).split('\n').map(line => line.trim()).filter(Boolean);
  if (trailers.length > 1) throw new Error('Use exactly one Publication-Batch trailer in the checked commit range');
  let publicationBatch;
  if (trailers.length) {
    publicationBatch = trailers[0].replace(/^Publication-Batch:\s*/i, '');
    const batch = parsePublicationBatch(publicationBatch);
    const addedSlugs = articles.filter(entry => entry.mode === 'publish').map(entry => path.basename(entry.article, '.md')).sort();
    if (JSON.stringify(addedSlugs) !== JSON.stringify(batch.slugs)) throw new Error('Publication-Batch trailer must match exactly the newly added articles in this diff');
  }
  const inventory = checkPublication({ root: options.root });
  const candidates = articles.map(({ article, mode }) => ({ article, mode, ...checkPublication({ root: options.root, article, mode, publicationBatch: mode === 'publish' ? publicationBatch : undefined }) }));
  return { ok: inventory.ok && candidates.every(result => result.ok), inventory, candidates };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = checkChangedArticles({ root: process.cwd(), base: process.env.SEO_BASE_SHA });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.ok ? 0 : 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { changedArticlePaths, checkChangedArticles } from '../site/changed-article-preflight.mjs';

function repository(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'phungha-changed-preflight-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const put = (name, value) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), value); };
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.test');
  put('content/articles/existing.md', '---\ntitle: Existing\ndate: 2026-11-01\n---\n\n## Existing\n');
  put('public/sitemap.xml', '<urlset><url><loc>https://phunghakorea.com/kien-thuc/existing/</loc></url></urlset>');
  git('add', '.'); git('commit', '-qm', 'Baseline');
  return { root, git, put, base: git('rev-parse', 'HEAD') };
}

test('checks actual added and modified articles rather than a previous fixed slug', t => {
  const f = repository(t);
  f.put('content/articles/existing.md', '---\ntitle: Updated\ndate: 2026-11-01\n---\n\n## Updated\n');
  f.put('content/articles/new-guide.md', '---\ntitle: New\ndate: 2026-11-24\n---\n\n## New\n');
  f.put('README.md', 'Unrelated documentation');
  f.git('add', '.'); f.git('commit', '-qm', 'Content update');
  assert.deepEqual(changedArticlePaths(f).sort(), ['content/articles/existing.md', 'content/articles/new-guide.md']);
  const result = checkChangedArticles(f);
  assert.equal(result.ok, false);
  assert.equal(result.candidates.length, 2);
  assert.equal(result.candidates.find(candidate => candidate.article.endsWith('existing.md')).mode, 'update');
  assert.equal(result.candidates.find(candidate => candidate.article.endsWith('new-guide.md')).mode, 'publish');
  assert.ok(result.candidates.every(candidate => candidate.errors.some(error => error.includes('Missing in-body'))));
});

test('technical-only commit still validates inventory without selecting an unrelated article', t => {
  const f = repository(t);
  f.put('README.md', 'Technical change'); f.git('add', '.'); f.git('commit', '-qm', 'Technical');
  const result = checkChangedArticles(f);
  assert.equal(result.ok, true);
  assert.deepEqual(result.candidates, []);
});

test('invalid or unavailable comparison base fails closed', t => {
  const f = repository(t);
  assert.throws(() => changedArticlePaths({ ...f, base: '' }), /SEO_BASE_SHA/);
  assert.throws(() => changedArticlePaths({ ...f, base: '0'.repeat(40) }), /SEO_BASE_SHA/);
  assert.throws(() => changedArticlePaths({ ...f, base: '--all' }), /SEO_BASE_SHA/);
  assert.throws(() => changedArticlePaths({ ...f, base: 'f'.repeat(40) }));
});

function addBatch(f, { mismatchedDate = false, updateExisting = false } = {}) {
  const slugs = ['guide-one', 'guide-two', 'guide-three'];
  const article = (slug, date) => [
    '---', 'title: ' + slug, 'description: A useful skincare guide', 'date: ' + date,
    'category: Skin care', 'cover: /assets/articles/cover-v1-960.webp',
    'coverAlt: Skincare portrait', '---', '', '## Useful guidance', '',
    '[Source](https://example.com/evidence)', '',
    '![Care illustration](/assets/articles/body-v1-960.webp)', ''
  ].join('\n');
  for (const slug of slugs) f.put('content/articles/' + slug + '.md', article(slug, mismatchedDate && slug === 'guide-three' ? '2026-11-29' : '2026-11-30'));
  if (updateExisting) f.put('content/articles/existing.md', article('Existing update', '2026-11-01').replace('date: 2026-11-01', 'date: 2026-11-01\nupdated: 2026-11-30'));
  f.put('public/sitemap.xml', '<urlset>' + ['existing', ...slugs].map(slug => '<url><loc>https://phunghakorea.com/kien-thuc/' + slug + '/</loc></url>').join('') + '</urlset>');
  f.put('infra/media-manifest.json', JSON.stringify(Object.fromEntries(['cover', 'body'].map(name => ['/assets/articles/' + name + '-v1-960.webp', { size: 100, sha256: 'a'.repeat(64), contentType: 'image/webp' }]))));
  return '2026-11-30:' + slugs.join(',');
}

test('CI accepts an exact batch trailer alongside an updated existing article', t => {
  const f = repository(t);
  const batch = addBatch(f, { updateExisting: true });
  f.git('add', '.'); f.git('commit', '-qm', 'Publish requested batch\n\nPublication-Batch: ' + batch);
  const result = checkChangedArticles(f);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.candidates.filter(candidate => candidate.mode === 'publish').length, 3);
  assert.equal(result.candidates.find(candidate => candidate.article.endsWith('existing.md')).mode, 'update');
});

test('CI blocks a same-day batch without an explicit trailer', t => {
  const f = repository(t);
  addBatch(f);
  f.git('add', '.'); f.git('commit', '-qm', 'Batch without declaration');
  const result = checkChangedArticles(f);
  assert.equal(result.ok, false);
  assert.ok(result.candidates.every(candidate => candidate.errors.some(error => error.includes('daily limit'))));
});

test('CI rejects incomplete, malformed, duplicated and wrong-date batch trailers', t => {
  for (const trailer of [
    '2026-11-30:guide-one,guide-two',
    '2026-11-30:guide-one,guide-two,unrelated',
    '2026-11-30:guide-one,guide-two,guide-two',
    '',
    '2026-11-30:guide-one,guide-two,guide-three\nPublication-Batch: 2026-11-30:guide-one,guide-two,guide-three'
  ]) {
    const f = repository(t);
    addBatch(f);
    f.git('add', '.'); f.git('commit', '-qm', 'Invalid batch\n\nPublication-Batch: ' + trailer);
    assert.throws(() => checkChangedArticles(f), /batch/i, trailer);
  }
  const f = repository(t);
  const batch = addBatch(f, { mismatchedDate: true });
  f.git('add', '.'); f.git('commit', '-qm', 'Wrong-date batch\n\nPublication-Batch: ' + batch);
  const result = checkChangedArticles(f);
  assert.equal(result.ok, false);
  assert.ok(result.candidates.some(candidate => candidate.errors.some(error => error.includes('outside the declared'))));
});

test('CI cannot reuse an earlier batch trailer for a later push', t => {
  const f = repository(t);
  const batch = addBatch(f);
  f.git('add', '.'); f.git('commit', '-qm', 'Approved batch\n\nPublication-Batch: ' + batch);
  f.base = f.git('rev-parse', 'HEAD');
  f.put('content/articles/guide-four.md', fs.readFileSync(path.join(f.root, 'content/articles/guide-one.md'), 'utf8').replace('title: guide-one', 'title: guide-four'));
  const sitemap = fs.readFileSync(path.join(f.root, 'public/sitemap.xml'), 'utf8');
  f.put('public/sitemap.xml', sitemap.replace('</urlset>', '<url><loc>https://phunghakorea.com/kien-thuc/guide-four/</loc></url></urlset>'));
  f.git('add', '.'); f.git('commit', '-qm', 'Later article without authorization');
  const result = checkChangedArticles(f);
  assert.equal(result.ok, false);
  assert.ok(result.candidates[0].errors.some(error => error.includes('daily limit')));
});

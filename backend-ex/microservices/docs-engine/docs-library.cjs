'use strict';
/**
 * Read-only library of the repository's markdown documentation (docs/, docs/guides, docs/api).
 *
 * The browser never sends a file path: documents are addressed by `<category>/<slug>` and resolved through a
 * whitelist built by scanning the three directories, so there is no path traversal surface.
 * Each document has an audience (any | staff | admin); callers only see documents their role satisfies.
 */
const fs = require('fs');
const path = require('path');
const roles = require('../../shared/roles.cjs');

const CATEGORIES = [
  { id: 'guides', label: 'Guides', description: 'How to use and configure FlowTicket', dir: '' },
  { id: 'reference', label: 'Platform reference', description: 'Architecture, deployment and development', dir: '' },
  { id: 'api', label: 'API', description: 'Integrate with the REST API, API keys and webhooks', dir: '' },
];

// Guides every signed-in member may read; everything else in guides/ is for staff unless listed as admin.
const GUIDE_AUDIENCE_ANY = new Set(['ENTERPRISE_USER_GUIDE', 'ROLES']);
const GUIDE_AUDIENCE_ADMIN = new Set([
  'USER_ADMIN_GUIDE', 'SSO', 'EMAIL_TO_TICKET', 'INBOUND_WEBHOOKS', 'INTAKE_CHANNELS', 'SECRETS_MANAGEMENT_GUIDE', 'SIEM_INTEGRATION_GUIDE',
  'ELASTIC_STACK_SETUP', 'CONCURRENCY_SCALING_GUIDE', 'SERVICE_TRACEABILITY_GUIDE', 'OBSERVABILITY_IMPLEMENTATION_GUIDE',
  'OBSERVABILITY_MONITORING_GUIDE', 'OBSERVABILITY_QUICK_REFERENCE', 'NOTIFICATION_API_REFERENCE', 'NOTIFICATION_QUICK_SETUP',
  'CUSTOM_FIELDS_DATA_SOURCES_GUIDE',
]);

function repoDocsRoot() {
  return process.env.DOCS_ROOT || path.resolve(__dirname, '..', '..', '..', 'docs');
}

function dirFor(categoryId, root) {
  if (categoryId === 'guides') return path.join(root, 'guides');
  if (categoryId === 'api') return path.join(root, 'api');
  return root;
}

function prettify(name) {
  const words = name.replace(/[_-]+/g, ' ').toLowerCase().trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function stripInline(text) {
  return String(text)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*_>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Removes emoji / pictographs used as decoration in the older guides so titles stay plain text.
function plain(text) {
  return String(text).replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, '').replace(/\s+/g, ' ').trim();
}

function analyse(markdown, fallbackTitle) {
  const lines = markdown.split(/\r?\n/);
  let title = null;
  let summary = '';
  const headings = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*```/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const h = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) {
      const level = h[1].length;
      const text = plain(stripInline(h[2]));
      if (level === 1 && !title) title = text;
      else if (level >= 2) headings.push({ level, text });
      continue;
    }
    if (!summary && title && line.trim() && !/^\s*([-*>|]|\d+\.|---|\*\*\*)/.test(line) && !/^\*\*/.test(line.trim())) {
      summary = plain(stripInline(line));
    }
  }
  if (summary.length > 220) summary = `${summary.slice(0, 217).trimEnd()}...`;
  const words = markdown.split(/\s+/).filter(Boolean).length;
  return { title: title || fallbackTitle, summary, headings, readingMinutes: Math.max(1, Math.round(words / 200)) };
}

function audienceFor(categoryId, base) {
  if (categoryId === 'api') return 'admin';
  if (categoryId === 'reference') return base === 'README' ? 'any' : 'admin';
  if (GUIDE_AUDIENCE_ANY.has(base)) return 'any';
  if (GUIDE_AUDIENCE_ADMIN.has(base)) return 'admin';
  return 'staff';
}

const cache = new Map(); // abs path -> { mtimeMs, size, content, meta }

function readDoc(abs, categoryId, base) {
  const stat = fs.statSync(abs);
  const hit = cache.get(abs);
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit;
  const content = fs.readFileSync(abs, 'utf8');
  const info = analyse(content, prettify(base));
  const entry = {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    content,
    meta: {
      id: `${categoryId}/${base}`,
      category: categoryId,
      slug: base,
      title: base === 'README' && categoryId === 'reference' ? 'Documentation overview' : info.title,
      summary: info.summary,
      audience: audienceFor(categoryId, base),
      readingMinutes: info.readingMinutes,
      updatedAt: new Date(stat.mtimeMs).toISOString(),
      headings: info.headings,
    },
  };
  cache.set(abs, entry);
  return entry;
}

/** All documents (meta + content) in the whitelist, regardless of the caller's role. */
function scan(root = repoDocsRoot()) {
  const docs = [];
  for (const cat of CATEGORIES) {
    const dir = dirFor(cat.id, root);
    let names = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const name of names.sort()) {
      if (!/^[A-Za-z0-9_.-]+\.md$/.test(name)) continue;
      const abs = path.join(dir, name);
      try {
        if (!fs.statSync(abs).isFile()) continue;
        const base = name.slice(0, -3);
        const entry = readDoc(abs, cat.id, base);
        docs.push({ meta: entry.meta, content: entry.content });
      } catch { /* an unreadable file is skipped, never fatal */ }
    }
  }
  return docs;
}

const visibleTo = (user, doc) => roles.hasLevel(user, doc.meta.audience);

function listLibrary(user, root) {
  const docs = scan(root).filter((d) => visibleTo(user, d));
  const categories = CATEGORIES
    .map(({ id, label, description }) => ({ id, label, description, count: docs.filter((d) => d.meta.category === id).length }))
    .filter((c) => c.count > 0);
  const documents = docs.map(({ meta }) => {
    const { headings, ...rest } = meta; // eslint-disable-line no-unused-vars
    return rest;
  });
  return { categories, documents };
}

function getDocument(user, category, slug, root) {
  if (!CATEGORIES.some((c) => c.id === category)) return null;
  const doc = scan(root).find((d) => d.meta.category === category && d.meta.slug === slug);
  if (!doc) return null;
  if (!visibleTo(user, doc)) return { forbidden: true };
  return { ...doc.meta, content: doc.content };
}

const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function search(user, query, root, limit = 20) {
  const terms = String(query || '').toLowerCase().split(/\s+/).filter((t) => t.length > 1).slice(0, 6);
  if (!terms.length) return [];
  // Short terms must be whole words ("sla" must not match "slash"); longer ones match word prefixes.
  const patterns = terms.map((t) => new RegExp(`\\b${escapeRe(t)}${t.length <= 3 ? '\\b' : ''}`, 'gi'));
  const results = [];
  for (const doc of scan(root)) {
    if (!visibleTo(user, doc)) continue;
    const body = doc.content.replace(/^#\s.*$/m, ''); // the title is scored separately
    let score = 0;
    let firstHit = -1;
    let matched = 0;
    for (const re of patterns) {
      const inTitle = new RegExp(re.source, 'i').test(doc.meta.title);
      const inHeading = doc.meta.headings.some((h) => new RegExp(re.source, 'i').test(h.text));
      const hits = [...body.matchAll(re)];
      if (inTitle) score += 10;
      if (inHeading) score += 4;
      if (hits.length) {
        score += 1 + Math.min(10, hits.length) * 0.3;
        if (firstHit === -1 || hits[0].index < firstHit) firstHit = hits[0].index;
      }
      if (inTitle || inHeading || hits.length) matched += 1;
    }
    if (matched < terms.length) continue; // every term has to appear somewhere in the document
    let snippet = '';
    if (firstHit !== -1) {
      const start = Math.max(0, firstHit - 60);
      snippet = plain(stripInline(body.slice(start, firstHit + 160)));
      if (start > 0) snippet = `...${snippet}`;
    }
    const { headings, ...rest } = doc.meta; // eslint-disable-line no-unused-vars
    results.push({ ...rest, score: Math.round(score * 10) / 10, snippet });
  }
  return results.sort((x, y) => y.score - x.score).slice(0, limit);
}

module.exports = { listLibrary, getDocument, search, repoDocsRoot, CATEGORIES };

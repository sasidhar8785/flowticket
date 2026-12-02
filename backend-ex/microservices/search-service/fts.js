'use strict';

/**
 * PostgreSQL full-text search for tickets (title, description, comments) and knowledge-base articles.
 *
 *  - tsvector columns + GIN indexes come from migration 222_full_text_search.sql. When a column is missing (older
 *    schema) the same expression is computed inline, so results stay correct - only slower.
 *  - Ranking: ts_rank_cd over weighted vectors (title A > description B > body C). A ticket whose comment matches is
 *    ranked below one whose own text matches. An exact ticket number (TICK-042) always comes first.
 *  - Snippets: ts_headline, computed only for the rows of the requested page. Matches are wrapped in the markers
 *    HL_START / HL_STOP (never HTML), so the browser can render them without innerHTML. Rich-text HTML in
 *    descriptions and comments is stripped before the snippet is built.
 *  - Role rules (see visibility()): staff see every ticket of the tenant including internal notes; everybody else
 *    (customers) only tickets they created or requested, only public comments, only published articles. Anything
 *    that cannot be proven safe fails closed: without comments.is_internal a customer gets no comment matches.
 */

const HL_START = '⟦'; // ⟦
const HL_STOP = '⟧';  // ⟧

// Role model shared by every service: viewer = customer, unknown roles are customers too (least privilege).
const { isStaff } = require('../../shared/roles.cjs');

/** Strip rich-text markup so snippets and highlights are plain text. */
const PLAIN = (expr) => `regexp_replace(replace(replace(coalesce(${expr}, ''), '&nbsp;', ' '), '&amp;', '&'), '<[^>]*>', ' ', 'g')`;

const headlineOptions = (maxWords) =>
  `StartSel=${HL_START}, StopSel=${HL_STOP}, MaxWords=${maxWords}, MinWords=${Math.max(5, maxWords - 20)}, MaxFragments=2, FragmentDelimiter=" … "`;

/**
 * Turn what the user typed into a tsquery source.
 *  - plain text      -> "tok1 & tok2 & lastTok:*"  (AND of all words, the last one matches as a prefix while typing)
 *  - "quoted", OR, -x -> websearch syntax
 * Returns null when there is nothing searchable.
 */
function parseSearchQuery(raw) {
  const q = String(raw == null ? '' : raw).trim().slice(0, 500);
  if (!q) return null;
  if (/"|(^|\s)-\S|\sor\s/i.test(q)) return { mode: 'web', text: q };
  const tokens = q.split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 8).map((t) => t.slice(0, 64));
  if (tokens.length === 0) return null;
  return { mode: 'prefix', text: tokens.map((t, i) => (i === tokens.length - 1 ? `${t}:*` : t)).join(' & '), tokens };
}

const tsQuerySql = (parsed, placeholder) =>
  parsed.mode === 'web' ? `websearch_to_tsquery('english', ${placeholder})` : `to_tsquery('english', ${placeholder})`;

/** Ticket-number candidates for an exact lookup ("tick-42" -> TICK-042 is NOT guessed; only the typed id is matched). */
function ticketIdCandidates(raw) {
  const q = String(raw || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{1,48}$/.test(q) || !/\d/.test(q)) return [];
  return [...new Set([q, q.toUpperCase()])];
}

// ---------------------------------------------------------------- schema detection
let schemaCache = { at: 0, promise: null };

/** Which FTS columns / tables exist. Cached for a minute; concurrent callers share one catalog query. */
function detectSchema(pool, { force = false } = {}) {
  if (!force && schemaCache.promise && Date.now() - schemaCache.at < 60_000) return schemaCache.promise;
  const promise = (async () => {
    const rows = (await pool.query(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public'
          AND ((table_name = 'tickets' AND column_name = 'search_vector')
            OR (table_name = 'comments' AND column_name IN ('search_vector', 'is_internal'))
            OR table_name IN ('kb_articles', 'knowledge_base_articles'))`
    )).rows;
    const has = (table, column) => rows.some((r) => r.table_name === table && r.column_name === column);
    const kbTable = rows.some((r) => r.table_name === 'kb_articles') ? 'kb_articles'
      : rows.some((r) => r.table_name === 'knowledge_base_articles') ? 'knowledge_base_articles' : null;
    return {
      ticketVector: has('tickets', 'search_vector'),
      commentVector: has('comments', 'search_vector'),
      commentInternal: has('comments', 'is_internal'),
      kbTable,
      kbVector: kbTable ? has(kbTable, 'search_vector') : false,
      kbSummary: kbTable ? has(kbTable, 'summary') : false,
    };
  })();
  schemaCache = { at: Date.now(), promise };
  promise.catch(() => { if (schemaCache.promise === promise) schemaCache = { at: 0, promise: null }; });
  return promise;
}
const resetSchemaCache = () => { schemaCache = { at: 0, promise: null }; };

// ---------------------------------------------------------------- visibility rules
/**
 * Role rules as SQL fragments. `params` is the shared parameter list ($1 is always the tenant id).
 */
function visibility(user, params) {
  if (isStaff(user)) {
    return { staff: true, ticket: `t.status <> 'deleted'`, commentFilter: '', commentsAllowed: true };
  }
  params.push(user && (user.id || user.userId) ? String(user.id || user.userId) : null);
  const idx = params.length;
  params.push(user && user.email ? String(user.email).toLowerCase() : null);
  const emailIdx = params.length;
  return {
    staff: false,
    ticket: `t.status <> 'deleted' AND (t.created_by = $${idx}::uuid OR lower(t.requester_email) = $${emailIdx})`,
    commentFilter: ' AND c.is_internal = false',
    commentsAllowed: true, // finalised against the schema in buildTicketSearch
  };
}

// ---------------------------------------------------------------- tickets (+ their comments)
/**
 * Build the ticket search statement. Pure: returns { text, params } (or null when the query is empty), so the role
 * rules can be unit-tested without a database.
 */
function buildTicketSearch({ user, tenantId, query, limit, offset, schema }) {
  const parsed = parseSearchQuery(query);
  if (!parsed) return null;

  const params = [tenantId];
  const vis = visibility(user, params);
  params.push(parsed.text);
  const qIdx = params.length;
  const tsq = tsQuerySql(parsed, `$${qIdx}`);

  const ids = ticketIdCandidates(query);
  params.push(ids);
  const idsIdx = params.length;

  const tVec = schema.ticketVector
    ? 't.search_vector'
    : `(setweight(to_tsvector('english', coalesce(t.title, '')), 'A') || setweight(to_tsvector('english', coalesce(t.description, '')), 'B'))`;
  const cVec = schema.commentVector ? 'c.search_vector' : `to_tsvector('english', coalesce(c.content, ''))`;

  // Customers must never see internal notes: without the column we cannot tell, so they get no comment matches.
  const commentsEnabled = vis.staff || schema.commentInternal;
  const commentVis = vis.staff ? '' : vis.commentFilter;
  const internalSelect = schema.commentInternal ? 'c.is_internal' : 'false';

  params.push(limit, offset);
  const limIdx = params.length - 1;
  const offIdx = params.length;

  const text = `
WITH q AS (SELECT ${tsq} AS tsq),
t_hits AS (
  SELECT t.id, ts_rank_cd(${tVec}, q.tsq) AS rank
    FROM tickets t, q
   WHERE t.tenant_id = $1 AND ${vis.ticket}
     AND (${tVec} @@ q.tsq OR t.id = ANY($${idsIdx}::varchar[]))
),
c_hits AS (
  ${commentsEnabled ? `SELECT c.ticket_id AS id, c.id AS comment_id, ts_rank_cd(${cVec}, q.tsq) AS rank
    FROM comments c JOIN tickets t ON t.id = c.ticket_id AND t.tenant_id = c.tenant_id, q
   WHERE c.tenant_id = $1 AND ${vis.ticket}${commentVis} AND ${cVec} @@ q.tsq` : `SELECT NULL::varchar AS id, NULL::int AS comment_id, NULL::real AS rank WHERE false`}
),
best_c AS (SELECT DISTINCT ON (id) id, comment_id, rank FROM c_hits ORDER BY id, rank DESC),
merged AS (
  SELECT COALESCE(a.id, b.id) AS id,
         b.comment_id,
         GREATEST(COALESCE(a.rank, 0), COALESCE(b.rank, 0) * 0.6)
           + CASE WHEN COALESCE(a.id, b.id) = ANY($${idsIdx}::varchar[]) THEN 100 ELSE 0 END AS score
    FROM t_hits a FULL JOIN best_c b ON a.id = b.id
),
page AS (
  SELECT id, comment_id, score, COUNT(*) OVER () AS total
    FROM merged ORDER BY score DESC, id DESC LIMIT $${limIdx} OFFSET $${offIdx}
)
SELECT p.id, p.score, p.total, p.comment_id,
       t.title, t.status::text AS status, t.priority::text AS priority, t.category, t.created_at, t.updated_at,
       ts_headline('english', t.title, q.tsq, '${headlineOptions(12)}') AS title_hl,
       ts_headline('english', ${PLAIN('t.description')}, q.tsq, '${headlineOptions(30)}') AS description_hl,
       CASE WHEN p.comment_id IS NULL THEN NULL
            ELSE ts_headline('english', ${PLAIN('c.content')}, q.tsq, '${headlineOptions(30)}') END AS comment_hl,
       ${commentsEnabled ? internalSelect : 'false'} AS comment_internal
  FROM page p
  JOIN tickets t ON t.id = p.id AND t.tenant_id = $1
  CROSS JOIN q
  LEFT JOIN comments c ON c.id = p.comment_id AND c.tenant_id = $1
 ORDER BY p.score DESC, p.id DESC`;
  return { text, params, parsed };
}

async function searchTickets({ pool, user, tenantId, query, limit = 20, offset = 0 }) {
  const schema = await detectSchema(pool);
  const built = buildTicketSearch({ user, tenantId, query, limit, offset, schema });
  if (!built) return { rows: [], total: 0 };
  const { rows } = await pool.query(built.text, built.params);
  return {
    total: rows.length ? parseInt(rows[0].total, 10) : 0,
    rows: rows.map((r) => ({
      id: r.id,
      entityType: 'tickets',
      title: r.title,
      description: stripToSnippet(r.description_hl),
      url: `/tickets/${encodeURIComponent(r.id)}`,
      score: normalizeScore(r.score),
      highlights: compact({
        title: r.title_hl,
        description: r.description_hl,
        comment: r.comment_hl,
      }),
      metadata: {
        status: r.status,
        priority: r.priority,
        category: r.category,
        matchedInComment: Boolean(r.comment_id),
        commentInternal: Boolean(r.comment_internal),
      },
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    })),
  };
}

// ---------------------------------------------------------------- knowledge base
function buildKnowledgeSearch({ user, tenantId, query, limit, offset, schema }) {
  const parsed = parseSearchQuery(query);
  if (!parsed || !schema.kbTable) return null;
  const params = [tenantId, parsed.text];
  const tsq = tsQuerySql(parsed, '$2');
  const vec = schema.kbVector
    ? 'k.search_vector'
    : `(setweight(to_tsvector('english', coalesce(k.title, '')), 'A')${schema.kbSummary ? ` || setweight(to_tsvector('english', coalesce(k.summary, '')), 'B')` : ''} || setweight(to_tsvector('english', coalesce(k.content, '')), 'C'))`;
  const statusRule = isStaff(user) ? `k.status IS DISTINCT FROM 'archived'` : `k.status = 'published'`;
  params.push(limit, offset);
  const text = `
WITH q AS (SELECT ${tsq} AS tsq),
page AS (
  SELECT k.id, ts_rank_cd(${vec}, q.tsq) AS rank, COUNT(*) OVER () AS total
    FROM ${schema.kbTable} k, q
   WHERE k.tenant_id = $1 AND ${statusRule} AND ${vec} @@ q.tsq
   ORDER BY rank DESC, k.updated_at DESC NULLS LAST
   LIMIT $3 OFFSET $4
)
SELECT k.id::text AS id, k.title, k.status, k.created_at, k.updated_at, p.rank AS score, p.total,
       ts_headline('english', k.title, q.tsq, '${headlineOptions(12)}') AS title_hl,
       ts_headline('english', ${PLAIN('k.content')}, q.tsq, '${headlineOptions(35)}') AS content_hl
  FROM page p JOIN ${schema.kbTable} k ON k.id = p.id CROSS JOIN q
 ORDER BY p.rank DESC, k.updated_at DESC NULLS LAST`;
  return { text, params, parsed };
}

async function searchKnowledge({ pool, user, tenantId, query, limit = 20, offset = 0 }) {
  const schema = await detectSchema(pool);
  const built = buildKnowledgeSearch({ user, tenantId, query, limit, offset, schema });
  if (!built) return { rows: [], total: 0 };
  const { rows } = await pool.query(built.text, built.params);
  return {
    total: rows.length ? parseInt(rows[0].total, 10) : 0,
    rows: rows.map((r) => ({
      id: r.id,
      entityType: 'knowledge_base',
      title: r.title,
      description: stripToSnippet(r.content_hl),
      url: `/knowledge-base/editor/${encodeURIComponent(r.id)}`,
      score: normalizeScore(r.score),
      highlights: compact({ title: r.title_hl, content: r.content_hl }),
      metadata: { status: r.status },
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    })),
  };
}

// ---------------------------------------------------------------- helpers
/** 0..1 for the UI: ts_rank_cd is small and unbounded; an exact ticket number carries a +100 boost. */
const normalizeScore = (raw) => {
  const n = Number(raw) || 0;
  return n >= 100 ? 1 : Math.max(0, Math.min(1, n));
};
const compact = (obj) => Object.fromEntries(
  Object.entries(obj).filter(([, v]) => typeof v === 'string' && v.includes(HL_START)).map(([k, v]) => [k, [v.trim()]])
);
/** Snippet without highlight markers (used for the plain `description` field). */
const stripToSnippet = (s) => String(s || '').split(HL_START).join('').split(HL_STOP).join('').trim();

/**
 * Search the entity types FTS owns. `types` is a subset of ['tickets', 'knowledge_base'].
 * Returns { results: [...], total } with tickets first, then articles.
 */
async function searchFullText({ pool, user, tenantId, query, types, limit = 20, page = 1 }) {
  const wanted = types.filter((t) => t === 'tickets' || t === 'knowledge_base');
  const perType = wanted.length > 1 ? Math.max(1, Math.ceil(limit / wanted.length)) : limit;
  const offset = (page - 1) * perType;
  const parts = await Promise.all(wanted.map((type) =>
    (type === 'tickets' ? searchTickets : searchKnowledge)({ pool, user, tenantId, query, limit: perType, offset })
  ));
  return {
    results: parts.flatMap((p) => p.rows),
    total: parts.reduce((sum, p) => sum + p.total, 0),
  };
}

module.exports = {
  HL_START, HL_STOP, isStaff, parseSearchQuery, ticketIdCandidates, detectSchema, resetSchemaCache,
  buildTicketSearch, buildKnowledgeSearch, searchTickets, searchKnowledge, searchFullText,
};

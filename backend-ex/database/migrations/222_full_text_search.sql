-- Full-text search: generated tsvector columns + GIN indexes for tickets, comments and knowledge-base articles.
-- The search service queries them with websearch_to_tsquery / ts_rank_cd / ts_headline (see search-service/fts.js).
-- Generated columns keep the vectors in sync without triggers; adding them rewrites the table once.

-- Tickets: title (weight A) + description (weight B).
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS search_vector tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english'::regconfig, coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english'::regconfig, coalesce(description, '')), 'B')
) STORED;
CREATE INDEX IF NOT EXISTS idx_tickets_search_vector ON tickets USING GIN (search_vector);

-- Comments. is_internal marks staff-only notes: search never returns them to customers.
ALTER TABLE comments ADD COLUMN IF NOT EXISTS is_internal BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE comments ADD COLUMN IF NOT EXISTS search_vector tsvector GENERATED ALWAYS AS (
    to_tsvector('english'::regconfig, coalesce(content, ''))
) STORED;
CREATE INDEX IF NOT EXISTS idx_comments_search_vector ON comments USING GIN (search_vector);
CREATE INDEX IF NOT EXISTS idx_comments_ticket_tenant ON comments (tenant_id, ticket_id);

-- Knowledge-base articles. The article table is kb_articles (knowledge-base-service) or, on schemas created from
-- the older base migration, knowledge_base_articles. Each one that exists gets the column and the index.
DO $$
BEGIN
    IF to_regclass('public.kb_articles') IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'kb_articles' AND column_name = 'search_vector') THEN
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'kb_articles' AND column_name = 'summary') THEN
            EXECUTE $q$ALTER TABLE kb_articles ADD COLUMN search_vector tsvector GENERATED ALWAYS AS (
                setweight(to_tsvector('english'::regconfig, coalesce(title, '')), 'A') ||
                setweight(to_tsvector('english'::regconfig, coalesce(summary, '')), 'B') ||
                setweight(to_tsvector('english'::regconfig, coalesce(content, '')), 'C')
            ) STORED$q$;
        ELSE
            EXECUTE $q$ALTER TABLE kb_articles ADD COLUMN search_vector tsvector GENERATED ALWAYS AS (
                setweight(to_tsvector('english'::regconfig, coalesce(title, '')), 'A') ||
                setweight(to_tsvector('english'::regconfig, coalesce(content, '')), 'C')
            ) STORED$q$;
        END IF;
    END IF;
    IF to_regclass('public.kb_articles') IS NOT NULL THEN
        CREATE INDEX IF NOT EXISTS idx_kb_articles_search_vector ON kb_articles USING GIN (search_vector);
    END IF;

    IF to_regclass('public.knowledge_base_articles') IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'knowledge_base_articles' AND column_name = 'search_vector') THEN
        EXECUTE $q$ALTER TABLE knowledge_base_articles ADD COLUMN search_vector tsvector GENERATED ALWAYS AS (
            setweight(to_tsvector('english'::regconfig, coalesce(title, '')), 'A') ||
            setweight(to_tsvector('english'::regconfig, coalesce(content, '')), 'C')
        ) STORED$q$;
    END IF;
    IF to_regclass('public.knowledge_base_articles') IS NOT NULL THEN
        CREATE INDEX IF NOT EXISTS idx_knowledge_base_articles_search_vector ON knowledge_base_articles USING GIN (search_vector);
    END IF;
END
$$;

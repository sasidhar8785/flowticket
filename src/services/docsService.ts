import { apiClient } from '@/lib/api-client';

export type DocAudience = 'any' | 'staff' | 'admin';

export interface DocCategory {
  id: string;
  label: string;
  description: string;
  count: number;
}

export interface DocSummary {
  id: string; // "<category>/<slug>"
  category: string;
  slug: string;
  title: string;
  summary: string;
  audience: DocAudience;
  readingMinutes: number;
  updatedAt: string;
}

export interface DocHeading {
  level: number;
  text: string;
}

export interface DocContent extends DocSummary {
  content: string;
  headings: DocHeading[];
}

export interface DocSearchResult extends DocSummary {
  score: number;
  snippet: string;
}

export interface DocLibrary {
  categories: DocCategory[];
  documents: DocSummary[];
}

/** In-app documentation served by the docs-engine service (the repository's docs/ folder). */
export const docsService = {
  async getLibrary(): Promise<DocLibrary> {
    return apiClient.get<DocLibrary>('/api/docs/library');
  },

  async getDocument(category: string, slug: string): Promise<DocContent> {
    return apiClient.get<DocContent>(`/api/docs/library/${encodeURIComponent(category)}/${encodeURIComponent(slug)}`);
  },

  async search(query: string): Promise<DocSearchResult[]> {
    const res = await apiClient.get<{ results: DocSearchResult[] }>('/api/docs/search', { params: { q: query } });
    return res.results;
  },
};

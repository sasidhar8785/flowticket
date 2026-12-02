import { apiClient } from '@/lib/api-client';

export interface SearchFilter {
  field: string;
  operator: 'equals' | 'contains' | 'starts_with' | 'ends_with' | 'greater_than' | 'less_than' | 'in' | 'between' | 'is_null' | 'is_not_null';
  value: any;
  label?: string;
}

export interface SearchFacet {
  field: string;
  name: string;
  type: 'terms' | 'range' | 'date_range';
  values?: Array<{ value: string; count: number; label?: string }>;
  min?: number;
  max?: number;
  dateMin?: string;
  dateMax?: string;
}

export interface SearchSort {
  field: string;
  direction: 'asc' | 'desc';
  label?: string;
}

export interface SavedSearch {
  id: string;
  name: string;
  description?: string;
  entityType: string;
  query: string;
  filters: SearchFilter[];
  sort: SearchSort[];
  isPublic: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  tags: string[];
}

export interface SearchParams {
  query?: string;
  entityType: 'tickets' | 'users' | 'assets' | 'knowledge_base' | 'workflows' | 'all';
  filters?: SearchFilter[];
  facets?: string[];
  sort?: SearchSort[];
  page?: number;
  limit?: number;
  includeArchived?: boolean;
  includeFacets?: boolean;
}

export interface SearchResult {
  id: string;
  entityType: string;
  title: string;
  description?: string;
  url: string;
  score: number;
  highlights: Record<string, string[]>;
  metadata: Record<string, any>;
  createdAt: string;
  updatedAt: string;
}

export interface SearchResponse {
  results: SearchResult[];
  total: number;
  page: number;
  limit: number;
  facets: SearchFacet[];
  suggestions?: string[];
  executionTimeMs: number;
  query: string;
}

export interface SearchHistory {
  id: string;
  query: string;
  entityType: string;
  resultCount: number;
  searchedAt: string;
  userId: string;
}

class SearchService {
  private baseUrl = '/api/search';

  /**
   * Perform a comprehensive search across entities
   */
  async search(params: SearchParams): Promise<SearchResponse> {
    const queryParams = new URLSearchParams();
    
    if (params.query) queryParams.append('q', params.query);
    queryParams.append('entityType', params.entityType);
    if (params.page) queryParams.append('page', params.page.toString());
    if (params.limit) queryParams.append('limit', params.limit.toString());
    if (params.includeArchived) queryParams.append('includeArchived', 'true');
    if (params.includeFacets) queryParams.append('includeFacets', 'true');

    // Add filters
    if (params.filters && params.filters.length > 0) {
      queryParams.append('filters', JSON.stringify(params.filters));
    }

    // Add facets
    if (params.facets && params.facets.length > 0) {
      queryParams.append('facets', params.facets.join(','));
    }

    // Add sorting
    if (params.sort && params.sort.length > 0) {
      queryParams.append('sort', JSON.stringify(params.sort));
    }

    // Errors are surfaced to the caller (an empty "fallback" result would hide a broken search service)
    return apiClient.request(`${this.baseUrl}?${queryParams.toString()}`);
  }

  /**
   * Get search suggestions as user types
   */
  async getSuggestions(query: string, entityType: string = 'all'): Promise<string[]> {
    const params = new URLSearchParams({ q: query, entityType });
    const response = await apiClient.request(`${this.baseUrl}/suggestions?${params.toString()}`);
    return response.suggestions;
  }

  /**
   * Get available facets for an entity type
   */
  async getAvailableFacets(entityType: string): Promise<SearchFacet[]> {
    const response = await apiClient.request(`${this.baseUrl}/facets/${entityType}`);
    return response.facets;
  }

  /**
   * Save a search for later use
   */
  async saveSearch(searchData: Omit<SavedSearch, 'id' | 'createdAt' | 'updatedAt' | 'createdBy'>): Promise<SavedSearch> {
    return await apiClient.request(`${this.baseUrl}/saved`, {
      method: 'POST',
      body: JSON.stringify(searchData)
    });
  }

  /**
   * Get user's saved searches
   */
  async getSavedSearches(entityType?: string): Promise<SavedSearch[]> {
    const params = entityType ? new URLSearchParams({ entityType }) : '';
    const response = await apiClient.request(`${this.baseUrl}/saved${params ? '?' + params : ''}`);
    return response.searches;
  }

  /**
   * Get public saved searches
   */
  async getPublicSavedSearches(entityType?: string): Promise<SavedSearch[]> {
    const params = new URLSearchParams({ public: 'true' });
    if (entityType) params.append('entityType', entityType);
    const response = await apiClient.request(`${this.baseUrl}/saved?${params.toString()}`);
    return response.searches;
  }

  /**
   * Execute a saved search
   */
  async executeSavedSearch(searchId: string, page: number = 1, limit: number = 20): Promise<SearchResponse> {
    return await apiClient.request(`${this.baseUrl}/saved/${searchId}/execute`, {
      method: 'POST',
      body: JSON.stringify({ page, limit })
    });
  }

  /**
   * Update a saved search
   */
  async updateSavedSearch(searchId: string, updates: Partial<SavedSearch>): Promise<SavedSearch> {
    return await apiClient.request(`${this.baseUrl}/saved/${searchId}`, {
      method: 'PUT',
      body: JSON.stringify(updates)
    });
  }

  /**
   * Delete a saved search
   */
  async deleteSavedSearch(searchId: string): Promise<void> {
    await apiClient.request(`${this.baseUrl}/saved/${searchId}`, {
      method: 'DELETE'
    });
  }

  /**
   * Get search history for current user
   */
  async getSearchHistory(limit: number = 50): Promise<SearchHistory[]> {
    const params = new URLSearchParams({ limit: limit.toString() });
    const response = await apiClient.request(`${this.baseUrl}/history?${params.toString()}`);
    return response.history;
  }

  /**
   * Clear search history
   */
  async clearSearchHistory(): Promise<void> {
    await apiClient.request(`${this.baseUrl}/history`, {
      method: 'DELETE'
    });
  }

  /**
   * Perform a quick search for specific entity
   */
  async quickSearch(query: string, entityType: string, limit: number = 10): Promise<SearchResult[]> {
    const response = await this.search({
      query,
      entityType: entityType as any,
      limit,
      includeFacets: false
    });
    return response.results;
  }

  /**
   * Export search results.
   * The search service has no export endpoint, so the matching results (up to 100, the service's page
   * limit) are fetched with the normal search and serialised in the browser.
   * `excel` is exported as CSV, which Excel opens directly.
   */
  async exportSearchResults(params: SearchParams, format: 'csv' | 'excel' | 'json' = 'csv'): Promise<Blob> {
    const response = await this.search({ ...params, page: 1, limit: 100, includeFacets: false });
    const results = response.results || [];

    if (format === 'json') {
      return new Blob([JSON.stringify(results, null, 2)], { type: 'application/json' });
    }

    const escape = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const header = ['id', 'type', 'title', 'description', 'url', 'score', 'created_at', 'updated_at'];
    const rows = results.map(r =>
      [r.id, r.entityType, r.title, r.description, r.url, r.score, r.createdAt, r.updatedAt].map(escape).join(',')
    );
    return new Blob([[header.join(','), ...rows].join('\n')], { type: 'text/csv' });
  }

  /**
   * Get search field definitions for building dynamic filters
   */
  async getSearchFields(entityType: string): Promise<Array<{
    field: string;
    label: string;
    type: 'text' | 'number' | 'date' | 'boolean' | 'select';
    options?: Array<{ value: string; label: string }>;
    searchable: boolean;
    filterable: boolean;
    sortable: boolean;
  }>> {
    const response = await apiClient.request(`${this.baseUrl}/fields/${entityType}`);
    return response.fields;
  }
}

export const searchService = new SearchService();
export default searchService;
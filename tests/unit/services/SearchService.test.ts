import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/api-client', () => ({
  apiClient: {
    request: vi.fn(),
  },
}));

import { apiClient } from '@/lib/api-client';
import { searchService } from '@/services/SearchService';

const mockRequest = apiClient.request as unknown as ReturnType<typeof vi.fn>;

const makeResult = (overrides: Record<string, unknown> = {}) => ({
  id: '1',
  entityType: 'tickets',
  title: 'Test Ticket',
  description: 'Test Description',
  url: '/tickets/1',
  score: 0.9,
  highlights: {},
  metadata: {},
  createdAt: '2025-09-30T00:00:00Z',
  updatedAt: '2025-09-30T00:00:00Z',
  ...overrides,
});

describe('SearchService Unit Tests', () => {
  beforeEach(() => {
    mockRequest.mockReset();
    vi.stubGlobal('fetch', vi.fn());
    localStorage.clear();
  });

  describe('search method', () => {
    it('performs a basic search with query and entity type', async () => {
      const mockResponse = {
        results: [makeResult()],
        total: 1,
        page: 1,
        limit: 20,
        facets: [],
        suggestions: [],
        executionTimeMs: 150,
        query: 'test',
      };
      mockRequest.mockResolvedValueOnce(mockResponse);

      const result = await searchService.search({ query: 'test', entityType: 'tickets' });

      expect(result).toEqual(mockResponse);
      expect(mockRequest).toHaveBeenCalledWith(
        expect.stringContaining('/api/search?q=test&entityType=tickets')
      );
    });

    it('encodes filters, sorting and pagination in the query string', async () => {
      mockRequest.mockResolvedValueOnce({ results: [], total: 0 });

      await searchService.search({
        query: 'filtered',
        entityType: 'tickets',
        filters: [{ field: 'status', operator: 'equals', value: 'open' }],
        sort: [{ field: 'created_at', direction: 'desc' }],
        page: 2,
        limit: 10,
      });

      const url = decodeURIComponent(mockRequest.mock.calls[0][0] as string);
      expect(url).toMatch(/filters=.*status.*equals.*open/);
      expect(url).toMatch(/sort=.*created_at.*desc/);
      expect(url).toContain('page=2');
      expect(url).toContain('limit=10');
    });

    it('surfaces request failures instead of returning an invented empty result', async () => {
      mockRequest.mockRejectedValueOnce(new Error('Network error'));

      await expect(searchService.search({ query: 'test', entityType: 'tickets' })).rejects.toThrow('Network error');
    });
  });

  describe('getSuggestions method', () => {
    it('returns search suggestions', async () => {
      const suggestions = ['test ticket', 'test user', 'test workflow'];
      mockRequest.mockResolvedValueOnce({ suggestions });

      const result = await searchService.getSuggestions('test', 'tickets');

      expect(result).toEqual(suggestions);
      expect(mockRequest).toHaveBeenCalledWith(
        expect.stringContaining('/api/search/suggestions?q=test&entityType=tickets')
      );
    });
  });

  describe('saveSearch method', () => {
    it('POSTs the saved search definition', async () => {
      const searchData = {
        name: 'My Saved Search',
        description: 'Test saved search',
        entityType: 'tickets',
        query: 'test',
        filters: [],
        sort: [],
        isPublic: false,
        tags: ['test'],
      };
      const saved = {
        id: 'search-1',
        ...searchData,
        createdBy: 'user-1',
        createdAt: '2025-09-30T00:00:00Z',
        updatedAt: '2025-09-30T00:00:00Z',
      };
      mockRequest.mockResolvedValueOnce(saved);

      const result = await searchService.saveSearch(searchData);

      expect(result).toEqual(saved);
      expect(mockRequest).toHaveBeenCalledWith(
        expect.stringContaining('/api/search/saved'),
        expect.objectContaining({ method: 'POST', body: JSON.stringify(searchData) })
      );
    });
  });

  describe('quickSearch method', () => {
    it('returns only the results and applies the limit', async () => {
      const results = [makeResult({ title: 'Quick Test' })];
      mockRequest.mockResolvedValueOnce({
        results,
        total: 1,
        page: 1,
        limit: 5,
        facets: [],
        executionTimeMs: 100,
        query: 'quick',
      });

      const result = await searchService.quickSearch('quick', 'tickets', 5);

      expect(result).toEqual(results);
      expect(mockRequest).toHaveBeenCalledWith(expect.stringMatching(/limit=5/));
    });
  });

  describe('exportSearchResults method', () => {
    // jsdom's Blob has no text(); read it with FileReader
    const readBlob = (blob: Blob) =>
      new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.readAsText(blob);
      });

    const response = {
      results: [
        { id: '1', entityType: 'tickets', title: 'Printer "jam"', description: 'Floor 2', url: '/tickets/1', score: 1, createdAt: 'a', updatedAt: 'b' },
      ],
      total: 1, page: 1, limit: 100, facets: [], executionTimeMs: 1, query: 'export test',
    };

    it('serialises the search results to CSV in the browser (the service has no export endpoint)', async () => {
      mockRequest.mockResolvedValueOnce(response);

      const blob = await searchService.exportSearchResults({ query: 'export test', entityType: 'tickets' }, 'csv');

      expect(mockRequest).toHaveBeenCalledWith(expect.stringMatching(/\/api\/search\?.*q=export\+test/));
      expect(blob.type).toBe('text/csv');
      const text = await readBlob(blob);
      expect(text.split('\n')[0]).toBe('id,type,title,description,url,score,created_at,updated_at');
      expect(text).toContain('"Printer ""jam"""');
    });

    it('serialises to JSON on request', async () => {
      mockRequest.mockResolvedValueOnce(response);

      const blob = await searchService.exportSearchResults({ query: 'export test', entityType: 'tickets' }, 'json');

      expect(blob.type).toBe('application/json');
      expect(JSON.parse(await readBlob(blob))).toHaveLength(1);
    });
  });
});

import { apiClient } from '@/lib/api-client';

// Enterprise-grade TypeScript interfaces
export interface KBArticle {
  id: string;
  title: string;
  content: string;
  summary: string;
  category_id: string;
  category_name?: string;
  author_id: string;
  author_name: string;
  status: 'draft' | 'review' | 'published' | 'archived';
  tags: string[];
  created_at: string;
  updated_at: string;
  published_at?: string;
  version: number;
  view_count: number;
  helpful_count: number;
  not_helpful_count: number;
  attachments?: KBAttachment[];
  metadata?: Record<string, any>;
}

export interface KBCategory {
  id: string;
  name: string;
  description: string;
  parent_id?: string;
  icon?: string;
  color?: string;
  sort_order: number;
  article_count: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  children?: KBCategory[];
}

export interface KBAttachment {
  id: string;
  filename: string;
  original_name: string;
  mime_type: string;
  size: number;
  url: string;
  created_at: string;
}

export interface KBComment {
  id: string;
  article_id: string;
  user_id: string;
  user_name: string;
  content: string;
  type: 'comment' | 'review' | 'suggestion';
  created_at: string;
}

export interface KBSearchParams {
  query?: string;
  category_id?: string;
  tags?: string[];
  status?: string;
  author_id?: string;
  page?: number;
  limit?: number;
  sort_by?: 'created_at' | 'updated_at' | 'title' | 'view_count' | 'helpful_count';
  sort_order?: 'asc' | 'desc';
}

export interface KBAnalytics {
  total_articles: number;
  published_articles: number;
  draft_articles: number;
  total_views: number;
  total_helpful: number;
  most_viewed_articles: KBArticle[];
  recent_activity: Array<{
    type: 'created' | 'updated' | 'published' | 'viewed';
    article_id: string;
    article_title: string;
    user_name: string;
    created_at: string;
  }>;
}

class KnowledgeBaseService {
  private readonly baseUrl = '/api/kb';
  private cache = new Map();
  private readonly cacheTimeout = 5 * 60 * 1000; // 5 minutes

  // Cache management for enterprise performance
  private getCacheKey(endpoint: string, params?: any): string {
    return `${endpoint}_${JSON.stringify(params || {})}`;
  }

  private setCache(key: string, data: any): void {
    this.cache.set(key, {
      data,
      timestamp: Date.now()
    });
  }

  private getCache(key: string): any {
    const cached = this.cache.get(key);
    if (cached && (Date.now() - cached.timestamp) < this.cacheTimeout) {
      return cached.data;
    }
    this.cache.delete(key);
    return null;
  }

  private clearCache(): void {
    this.cache.clear();
  }

  // Enterprise error handling with retry logic
  private async makeRequest<T>(
    endpoint: string,
    options: RequestInit = {},
    useCache: boolean = true
  ): Promise<T> {
    const cacheKey = this.getCacheKey(endpoint, options.body);
    
    if (useCache && options.method === 'GET') {
      const cached = this.getCache(cacheKey);
      if (cached) return cached;
    }

    // Only retry reads: re-sending a mutation after a timeout could apply it twice
    const isRead = !options.method || options.method === 'GET';
    const maxRetries = isRead ? 3 : 1;
    let lastError: Error;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        const response = await apiClient.request(endpoint, options);
        
        if (useCache && options.method === 'GET') {
          this.setCache(cacheKey, response);
        }
        
        // Clear cache on mutations
        if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(options.method || 'GET')) {
          this.clearCache();
        }

        return response;
      } catch (error) {
        lastError = error as Error;
        
        // Don't retry on 4xx errors (client errors)
        if (error instanceof Error && error.message.includes('4')) {
          throw error;
        }
        
        // Wait before retry with exponential backoff
        if (attempt < maxRetries) {
          await new Promise(resolve => setTimeout(resolve, Math.pow(2, attempt) * 1000));
        }
      }
    }

    throw lastError!;
  }

  // Article Management Methods
  async getArticles(params: KBSearchParams = {}): Promise<{
    articles: KBArticle[];
    total: number;
    page: number;
    pages: number;
  }> {
    try {
      const queryParams = new URLSearchParams();
      Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined && value !== null) {
          if (Array.isArray(value)) {
            queryParams.append(key, value.join(','));
          } else {
            queryParams.append(key, value.toString());
          }
        }
      });

      const response = await this.makeRequest<any>(
        `${this.baseUrl}/articles?${queryParams.toString()}`
      );

      return response.data || response;
    } catch (error) {
      console.error('KB Service error:', error);
      throw error instanceof Error ? error : new Error('Failed to fetch knowledge base articles. Please check if the KB service is running.');
    }
  }

  async getArticle(id: string): Promise<KBArticle> {
    try {
      const response = await this.makeRequest<any>(`${this.baseUrl}/articles/${id}`);
      return response.data || response;
    } catch (error) {
      console.error('KB Service error:', error);
      throw error instanceof Error ? error : new Error('Failed to fetch knowledge base article. Please check if the KB service is running.');
    }
  }

  async submitFeedback(id: string, helpful: boolean): Promise<{ helpful_count: number; not_helpful_count: number }> {
    const response = await this.makeRequest<any>(
      `${this.baseUrl}/articles/${id}/feedback`,
      { method: 'POST', body: JSON.stringify({ helpful }) },
      false
    );
    return response.data || response;
  }

  async createArticle(article: Partial<KBArticle>): Promise<KBArticle> {
    try {
      const response = await this.makeRequest<any>(
        `${this.baseUrl}/articles`,
        {
          method: 'POST',
          body: JSON.stringify(article)
        },
        false
      );
      return response.data || response;
    } catch (error) {
      console.error('KB Service error:', error);
      throw error instanceof Error ? error : new Error('Failed to create knowledge base article. Please check if the KB service is running.');
    }
  }

  async updateArticle(id: string, updates: Partial<KBArticle>): Promise<KBArticle> {
    try {
      const response = await this.makeRequest<any>(
        `${this.baseUrl}/articles/${id}`,
        {
          method: 'PUT',
          body: JSON.stringify(updates)
        },
        false
      );
      return response.data || response;
    } catch (error) {
      console.error('KB Service error:', error);
      throw error instanceof Error ? error : new Error('Failed to update article. Please check if the KB service is running.');
    }
  }

  async deleteArticle(id: string): Promise<void> {
    try {
      await this.makeRequest<any>(
        `${this.baseUrl}/articles/${id}`,
        { method: 'DELETE' },
        false
      );
    } catch (error) {
      console.error('KB Service error:', error);
      throw error instanceof Error ? error : new Error('Failed to delete article. Please check if the KB service is running.');
    }
  }

  // Category Management Methods
  async getCategories(): Promise<KBCategory[]> {
    try {
      const response = await this.makeRequest<any>(`${this.baseUrl}/categories`);
      return response.data || response;
    } catch (error) {
      console.error('KB Service error:', error);
      throw error instanceof Error ? error : new Error('Failed to fetch categories. Please check if the KB service is running.');
    }
  }

  async createCategory(category: Partial<KBCategory>): Promise<KBCategory> {
    try {
      const response = await this.makeRequest<any>(
        `${this.baseUrl}/categories`,
        {
          method: 'POST',
          body: JSON.stringify(category)
        },
        false
      );
      return response.data || response;
    } catch (error) {
      console.error('KB Service error:', error);
      throw error instanceof Error ? error : new Error('Failed to create category. Please check if the KB service is running.');
    }
  }

  // Analytics Methods
  async getAnalytics(): Promise<KBAnalytics> {
    try {
      const response = await this.makeRequest<any>(`${this.baseUrl}/analytics`);
      return response.data || response;
    } catch (error) {
      console.error('KB Service error:', error);
      throw error instanceof Error ? error : new Error('Failed to fetch analytics. Please check if the KB service is running.');
    }
  }

  // Search Methods
  async searchArticles(query: string, filters: Partial<KBSearchParams> = {}): Promise<{
    articles: KBArticle[];
    total: number;
    suggestions?: string[];
  }> {
    try {
      const params = { ...filters, query };
      const response = await this.makeRequest<any>(
        `${this.baseUrl}/search`,
        {
          method: 'POST',
          body: JSON.stringify(params)
        }
      );
      return response.data || response;
    } catch (error) {
      console.error('KB Service error:', error);
      throw error instanceof Error ? error : new Error('Failed to search articles. Please check if the KB service is running.');
    }
  }
}

export const knowledgeBaseService = new KnowledgeBaseService();

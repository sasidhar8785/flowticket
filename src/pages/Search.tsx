import React from 'react';
import { useSearchParams, useNavigate } from 'react-router';
import { useEffectiveTenant } from '@/hooks/useTenant';
import { Building2 } from 'lucide-react';
import { AdvancedSearch } from '@/components/search/AdvancedSearch';
import { SearchResult } from '@/services/SearchService';

export default function SearchPage() {
  const { tenantName } = useEffectiveTenant();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const initialQuery = searchParams.get('q') || '';
  const initialEntityType = searchParams.get('type') || 'all';

  const handleResultSelect = (result: SearchResult) => {
    // Navigate to the appropriate page based on entity type
    switch (result.entityType) {
      case 'ticket':
        navigate(`/tickets/${result.id}`);
        break;
      case 'user':
        navigate(`/users?search=${encodeURIComponent(result.title || '')}`);
        break;
      case 'asset':
        navigate('/cmdb');
        break;
      case 'knowledge_article':
        navigate(`/knowledge-base/article/${result.id}`);
        break;
      case 'workflow':
        navigate('/workflows');
        break;
      default:
        if (result.url?.startsWith('/')) navigate(result.url);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center gap-2 mb-1">
          <Building2 className="h-5 w-5 text-muted-foreground" />
          <span className="text-sm text-muted-foreground">{tenantName}</span>
        </div>
        <h1 className="text-3xl font-semibold tracking-tight">Search</h1>
        <p className="text-muted-foreground">
          Find tickets, users, assets, articles and workflows.
        </p>
      </div>

      <AdvancedSearch
        initialQuery={initialQuery}
        initialEntityType={initialEntityType}
        onResultSelect={handleResultSelect}
        className="w-full"
      />
    </div>
  );
}

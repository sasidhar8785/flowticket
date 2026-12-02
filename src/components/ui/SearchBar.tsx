import React, { useState } from 'react';
import { useNavigate } from 'react-router';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Search, X } from 'lucide-react';
import { cn } from '@/lib/utils';

interface SearchBarProps {
  className?: string;
  placeholder?: string;
  onSearch?: (query: string) => void;
  compact?: boolean;
}

export function SearchBar({ 
  className, 
  placeholder = "Search", 
  onSearch,
  compact = false 
}: SearchBarProps) {
  const [query, setQuery] = useState('');
  const [isExpanded, setIsExpanded] = useState(!compact);
  const navigate = useNavigate();

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (query.trim()) {
      if (onSearch) {
        onSearch(query.trim());
      } else {
        // Navigate to search page with query
        navigate(`/search?q=${encodeURIComponent(query.trim())}`);
      }
    }
  };

  const handleClear = () => {
    setQuery('');
    if (compact) {
      setIsExpanded(false);
    }
  };

  if (compact && !isExpanded) {
    return (
      <Button
        variant="ghost"
        size="sm"
        className={cn("h-11 w-11 p-0", className)}
        onClick={() => setIsExpanded(true)}
        aria-label="Open search"
      >
        <Search className="h-4 w-4" />
      </Button>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      role="search"
      // Compact mode (phones): the field takes over the whole header bar instead of pushing the other controls off screen.
      className={cn(compact ? "fixed inset-x-0 top-0 z-50 flex h-16 items-center border-b bg-background px-3" : "relative", className)}
    >
      <div className={cn("relative", compact && "w-full")}>
        <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input
          type="search"
          aria-label="Search"
          placeholder={placeholder}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className={cn(
            "pl-10 pr-10",
            "h-11 w-full"
          )}
          autoFocus={compact && isExpanded}
        />
        {query && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="absolute right-0 top-1/2 transform -translate-y-1/2 h-11 w-11 p-0"
            onClick={handleClear}
            aria-label="Clear search"
          >
            <X className="h-4 w-4" />
          </Button>
        )}
      </div>
    </form>
  );
}

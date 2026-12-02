import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Search, Filter, Save, History, Download, BookOpen, X, Plus, ChevronDown, Loader2, Ticket, Users, Database, Workflow, FileText, User } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Checkbox } from '@/components/ui/checkbox';
import { useToast } from '@/hooks/use-toast';
import { useDebounce } from '@/hooks/use-debounce';
import { 
  searchService, 
  SearchParams, 
  SearchResult, 
  SearchFilter, 
  SearchFacet, 
  SearchSort,
  SavedSearch 
} from '@/services/SearchService';
import { formatDistanceToNow } from 'date-fns';
import { HighlightedText } from '@/components/search/HighlightedText';

interface AdvancedSearchProps {
  className?: string;
  initialQuery?: string;
  initialEntityType?: string;
  onResultSelect?: (result: SearchResult) => void;
  compact?: boolean;
}

export const AdvancedSearch: React.FC<AdvancedSearchProps> = ({
  className = "",
  initialQuery = "",
  initialEntityType = "all",
  onResultSelect,
  compact = false
}) => {
  // State management
  const [query, setQuery] = useState(initialQuery);
  const [entityType, setEntityType] = useState(initialEntityType);
  const [filters, setFilters] = useState<SearchFilter[]>([]);
  const [sort, setSort] = useState<SearchSort[]>([]);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [facets, setFacets] = useState<SearchFacet[]>([]);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [savedSearches, setSavedSearches] = useState<SavedSearch[]>([]);
  const [searchHistory, setSearchHistory] = useState<any[]>([]);
  const [availableFields, setAvailableFields] = useState<any[]>([]);
  
  // UI State
  const [isSearching, setIsSearching] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [totalResults, setTotalResults] = useState(0);
  const [executionTime, setExecutionTime] = useState(0);
  
  // Dialog states
  const [saveSearchOpen, setSaveSearchOpen] = useState(false);
  const [saveSearchName, setSaveSearchName] = useState('');
  const [saveSearchDescription, setSaveSearchDescription] = useState('');
  const [makeSearchPublic, setMakeSearchPublic] = useState(false);

  const { toast } = useToast();
  const debouncedQuery = useDebounce(query, 300);

  // Entity type options
  const entityTypes: { value: string; label: string; Icon: LucideIcon }[] = [
    { value: 'all', label: 'All content', Icon: Search },
    { value: 'tickets', label: 'Tickets', Icon: Ticket },
    { value: 'users', label: 'Users', Icon: Users },
    { value: 'assets', label: 'Assets', Icon: Database },
    { value: 'knowledge_base', label: 'Knowledge base', Icon: BookOpen },
    { value: 'workflows', label: 'Workflows', Icon: Workflow },
  ];


  // Debounced search effect
  useEffect(() => {
    if (debouncedQuery.trim()) {
      handleSearch();
      if (debouncedQuery.length > 2) {
        loadSuggestions();
      }
    } else {
      setResults([]);
      setSuggestions([]);
    }
  }, [debouncedQuery, entityType, filters, sort, currentPage]);

  // Load initial data
  useEffect(() => {
    loadSavedSearches();
    loadSearchHistory();
    if (entityType !== 'all') {
      loadAvailableFields();
    }
  }, [entityType]);

  const handleSearch = useCallback(async () => {
    if (!debouncedQuery.trim() && filters.length === 0) {
      setResults([]);
      return;
    }

    setIsSearching(true);
    try {
      const searchParams: SearchParams = {
        query: debouncedQuery,
        entityType: entityType as any,
        filters,
        sort,
        page: currentPage,
        limit: 20,
        includeFacets: true
      };

      const response = await searchService.search(searchParams);
      
      setResults(response.results);
      setFacets(response.facets);
      setTotalResults(response.total);
      setExecutionTime(response.executionTimeMs);
      
    } catch (error) {
      console.error('Search error:', error);
      toast({
        title: 'Search Error',
        description: 'Failed to perform search. Please try again.',
        variant: 'destructive'
      });
    } finally {
      setIsSearching(false);
    }
  }, [debouncedQuery, entityType, filters, sort, currentPage, toast]);

  const loadSuggestions = useCallback(async () => {
    try {
      const suggestions = await searchService.getSuggestions(debouncedQuery, entityType);
      setSuggestions(suggestions);
      setShowSuggestions(suggestions.length > 0);
    } catch (error) {
      console.error('Error loading suggestions:', error);
    }
  }, [debouncedQuery, entityType]);

  const loadSavedSearches = useCallback(async () => {
    try {
      const searches = await searchService.getSavedSearches(entityType === 'all' ? undefined : entityType);
      setSavedSearches(searches);
    } catch (error) {
      console.error('Error loading saved searches:', error);
    }
  }, [entityType]);

  const loadSearchHistory = useCallback(async () => {
    try {
      const history = await searchService.getSearchHistory(20);
      setSearchHistory(history);
    } catch (error) {
      console.error('Error loading search history:', error);
    }
  }, []);

  const loadAvailableFields = useCallback(async () => {
    try {
      const fields = await searchService.getSearchFields(entityType);
      setAvailableFields(fields);
    } catch (error) {
      console.error('Error loading available fields:', error);
    }
  }, [entityType]);

  const handleAddFilter = () => {
    const newFilter: SearchFilter = {
      field: availableFields[0]?.field || 'title',
      operator: 'contains',
      value: ''
    };
    setFilters([...filters, newFilter]);
  };

  const handleUpdateFilter = (index: number, updates: Partial<SearchFilter>) => {
    const updatedFilters = [...filters];
    updatedFilters[index] = { ...updatedFilters[index], ...updates };
    setFilters(updatedFilters);
  };

  const handleRemoveFilter = (index: number) => {
    setFilters(filters.filter((_, i) => i !== index));
  };

  const handleSaveSearch = async () => {
    if (!saveSearchName.trim()) {
      toast({
        title: 'Name Required',
        description: 'Please enter a name for the saved search.',
        variant: 'destructive'
      });
      return;
    }

    try {
      const searchData = {
        name: saveSearchName,
        description: saveSearchDescription,
        entityType,
        query: debouncedQuery,
        filters,
        sort,
        isPublic: makeSearchPublic,
        tags: []
      };

      await searchService.saveSearch(searchData);
      
      toast({
        title: 'Search Saved',
        description: `Search "${saveSearchName}" has been saved successfully.`
      });

      setSaveSearchOpen(false);
      setSaveSearchName('');
      setSaveSearchDescription('');
      setMakeSearchPublic(false);
      loadSavedSearches();
      
    } catch (error) {
      console.error('Error saving search:', error);
      toast({
        title: 'Save Error',
        description: 'Failed to save search. Please try again.',
        variant: 'destructive'
      });
    }
  };

  const handleExecuteSavedSearch = async (savedSearch: SavedSearch) => {
    try {
      const response = await searchService.executeSavedSearch(savedSearch.id, 1, 20);
      setQuery(savedSearch.query);
      setEntityType(savedSearch.entityType);
      setFilters(savedSearch.filters);
      setSort(savedSearch.sort);
      setResults(response.results);
      setFacets(response.facets);
      setTotalResults(response.total);
      setExecutionTime(response.executionTimeMs);
      setCurrentPage(1);
    } catch (error) {
      console.error('Error executing saved search:', error);
      toast({
        title: 'Execution Error',
        description: 'Failed to execute saved search.',
        variant: 'destructive'
      });
    }
  };

  const handleExportResults = async () => {
    try {
      const searchParams: SearchParams = {
        query: debouncedQuery,
        entityType: entityType as any,
        filters,
        sort
      };

      const blob = await searchService.exportSearchResults(searchParams, 'csv');
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `search-results-${Date.now()}.csv`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);

      toast({
        title: 'Export Complete',
        description: 'Search results have been exported successfully.'
      });
      
    } catch (error) {
      console.error('Error exporting results:', error);
      toast({
        title: 'Export Error',
        description: 'Failed to export search results.',
        variant: 'destructive'
      });
    }
  };

  const handleSuggestionClick = (suggestion: string) => {
    setQuery(suggestion);
    setShowSuggestions(false);
  };

  const handleResultClick = (result: SearchResult) => {
    if (onResultSelect) {
      onResultSelect(result);
    } else {
      // Default navigation
      window.open(result.url, '_blank');
    }
  };

  const getResultIcon = (entityType: string): LucideIcon => {
    switch (entityType) {
      case 'ticket':
      case 'tickets': return Ticket;
      case 'user': return User;
      case 'asset': return Database;
      case 'workflow': return Workflow;
      default: return FileText;
    }
  };

  const renderFilterBuilder = () => (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h4 className="text-sm font-medium">Filters</h4>
        <Button
          size="sm"
          variant="outline"
          onClick={handleAddFilter}
          className="h-8"
        >
          <Plus className="h-3 w-3 mr-1" />
          <span className="hidden sm:inline">Add Filter</span>
          <span className="sm:hidden">Add</span>
        </Button>
      </div>
      
      {filters.map((filter, index) => (
        <div key={index} className="flex flex-col sm:grid sm:grid-cols-12 gap-2 items-stretch sm:items-center">
          <Select
            value={filter.field}
            onValueChange={(value) => handleUpdateFilter(index, { field: value })}
          >
            <SelectTrigger className="sm:col-span-3 h-8">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {availableFields.map((field) => (
                <SelectItem key={field.field} value={field.field}>
                  {field.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          
          <Select
            value={filter.operator}
            onValueChange={(value) => handleUpdateFilter(index, { operator: value as any })}
          >
            <SelectTrigger className="sm:col-span-3 h-8">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="equals">Equals</SelectItem>
              <SelectItem value="contains">Contains</SelectItem>
              <SelectItem value="starts_with">Starts With</SelectItem>
              <SelectItem value="ends_with">Ends With</SelectItem>
              <SelectItem value="greater_than">Greater Than</SelectItem>
              <SelectItem value="less_than">Less Than</SelectItem>
            </SelectContent>
          </Select>
          
          <div className="flex gap-2">
            <Input
              value={filter.value}
              onChange={(e) => handleUpdateFilter(index, { value: e.target.value })}
              placeholder="Value"
              className="flex-1 sm:col-span-5 h-8"
            />
            
            <Button
              size="sm"
              variant="ghost"
              onClick={() => handleRemoveFilter(index)}
              className="h-8 w-8 p-0 flex-shrink-0"
            >
              <X className="h-3 w-3" />
            </Button>
          </div>
        </div>
      ))}
    </div>
  );

  const renderFacets = () => (
    <div className="space-y-4">
      {facets.map((facet) => (
        <div key={facet.field} className="space-y-2">
          <h4 className="text-sm font-medium">{facet.name}</h4>
          <div className="space-y-1">
            {facet.values?.slice(0, 5).map((value) => (
              <div key={value.value} className="flex items-center justify-between text-xs">
                <Checkbox
                  id={`${facet.field}-${value.value}`}
                  checked={filters.some(f => f.field === facet.field && f.value === value.value)}
                  onCheckedChange={(checked) => {
                    if (checked) {
                      setFilters([...filters, {
                        field: facet.field,
                        operator: 'equals',
                        value: value.value
                      }]);
                    } else {
                      setFilters(filters.filter(f => !(f.field === facet.field && f.value === value.value)));
                    }
                  }}
                />
                <label
                  htmlFor={`${facet.field}-${value.value}`}
                  className="flex-1 ml-2 cursor-pointer"
                >
                  {value.label || value.value}
                </label>
                <span className="text-muted-foreground">({value.count})</span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );

  const renderSearchResults = () => (
    <div className="space-y-3">
      {/* Results header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="text-sm text-muted-foreground">
          {totalResults > 0 && (
            <>
              {totalResults.toLocaleString()} results found in {executionTime}ms
            </>
          )}
        </div>
        {results.length > 0 && (
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={handleExportResults}>
              <Download className="h-3 w-3 mr-1" />
              <span className="hidden sm:inline">Export</span>
            </Button>
            <Dialog open={saveSearchOpen} onOpenChange={setSaveSearchOpen}>
              <DialogTrigger asChild>
                <Button size="sm" variant="outline">
                  <Save className="h-3 w-3 mr-1" />
                  <span className="hidden sm:inline">Save search</span>
                  <span className="sm:hidden">Save</span>
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Save search</DialogTitle>
                  <DialogDescription>
                    Save this search configuration for later use.
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-4">
                  <Input
                    placeholder="Search name"
                    value={saveSearchName}
                    onChange={(e) => setSaveSearchName(e.target.value)}
                  />
                  <Input
                    placeholder="Description (optional)"
                    value={saveSearchDescription}
                    onChange={(e) => setSaveSearchDescription(e.target.value)}
                  />
                  <div className="flex items-center space-x-2">
                    <Checkbox
                      id="public"
                      checked={makeSearchPublic}
                      onCheckedChange={(checked) => setMakeSearchPublic(checked as boolean)}
                    />
                    <label htmlFor="public" className="text-sm">
                      Make this search public
                    </label>
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button variant="outline" onClick={() => setSaveSearchOpen(false)}>
                      Cancel
                    </Button>
                    <Button onClick={handleSaveSearch}>Save</Button>
                  </div>
                </div>
              </DialogContent>
            </Dialog>
          </div>
        )}
      </div>

      {/* Results list */}
      <div className="space-y-2">
        {results.map((result) => (
          <Card
            key={result.id}
            className="cursor-pointer hover:bg-muted/50 transition-colors"
            onClick={() => handleResultClick(result)}
          >
            <CardContent className="p-3 sm:p-4">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                <div className="flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {React.createElement(getResultIcon(result.entityType), { className: 'h-5 w-5 shrink-0 text-muted-foreground', 'aria-hidden': true })}
                    <h3 className="font-medium text-sm flex-1 min-w-0 truncate sm:truncate-none">{result.title}</h3>
                    <Badge variant="secondary" className="text-xs">
                      {result.entityType}
                    </Badge>
                  </div>
                  {result.description && (
                    <p className="text-xs text-muted-foreground line-clamp-2">
                      {result.description}
                    </p>
                  )}
                  {result.highlights && Object.keys(result.highlights).length > 0 && (
                    <div className="text-xs">
                      {Object.entries(result.highlights).map(([field, highlights]) => {
                        const snippet = Array.isArray(highlights) ? highlights[0] : highlights;
                        if (typeof snippet !== 'string' || !snippet) return null;
                        return (
                          <div key={field} className="block sm:inline-block sm:mr-4 mb-1 sm:mb-0">
                            <span className="font-medium capitalize">{field}:</span>
                            <HighlightedText text={snippet} className="ml-1" />
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
                <div className="text-right text-xs text-muted-foreground flex-shrink-0">
                  <div>Score: {Math.round(result.score * 100)}%</div>
                  <div className="hidden sm:block">{formatDistanceToNow(new Date(result.updatedAt))} ago</div>
                </div>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Pagination */}
      {totalResults > 20 && (
        <div className="flex justify-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={currentPage === 1}
            onClick={() => setCurrentPage(currentPage - 1)}
          >
            Previous
          </Button>
          <span className="text-sm text-muted-foreground py-2">
            Page {currentPage} of {Math.ceil(totalResults / 20)}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={currentPage >= Math.ceil(totalResults / 20)}
            onClick={() => setCurrentPage(currentPage + 1)}
          >
            Next
          </Button>
        </div>
      )}
    </div>
  );

  if (compact) {
    return (
      <div className={`relative ${className}`}>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search tickets, users, assets..."
            className="pl-10 pr-12"
            onFocus={() => setShowSuggestions(suggestions.length > 0)}
          />
          {isSearching && (
            <Loader2 className="absolute right-3 top-1/2 transform -translate-y-1/2 h-4 w-4 animate-spin" />
          )}
        </div>

        {/* Suggestions dropdown */}
        {showSuggestions && suggestions.length > 0 && (
          <Card className="absolute top-full left-0 right-0 z-50 mt-1">
            <CardContent className="p-2">
              {suggestions.slice(0, 5).map((suggestion, index) => (
                <div
                  key={index}
                  className="px-2 py-1 hover:bg-muted rounded cursor-pointer text-sm"
                  onClick={() => handleSuggestionClick(suggestion)}
                >
                  {suggestion}
                </div>
              ))}
            </CardContent>
          </Card>
        )}
      </div>
    );
  }

  return (
    <div className={`space-y-4 ${className}`}>
      {/* Search Header */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2">
            <Search className="h-5 w-5" />
            Advanced search
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Main search input */}
          <div className="relative">
            <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Enter your search query..."
              className="pl-10 pr-12"
              onFocus={() => setShowSuggestions(suggestions.length > 0)}
            />
            {isSearching && (
              <Loader2 className="absolute right-3 top-1/2 transform -translate-y-1/2 h-4 w-4 animate-spin" />
            )}
          </div>

          {/* Entity type selector and filter toggle */}
          <div className="flex flex-col sm:flex-row gap-2">
            <Select value={entityType} onValueChange={setEntityType}>
              <SelectTrigger className="w-full sm:w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {entityTypes.map((type) => (
                  <SelectItem key={type.value} value={type.value}>
                    <span className="flex items-center gap-2">
                      <type.Icon className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                      {type.label}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            
            <Button
              variant="outline"
              onClick={() => setShowFilters(!showFilters)}
              className="flex items-center justify-center gap-2 w-full sm:w-auto"
            >
              <Filter className="h-4 w-4" />
              <span className="sm:hidden">Filters ({filters.length})</span>
              <span className="hidden sm:inline">Filters ({filters.length})</span>
              <ChevronDown className={`h-4 w-4 transition-transform ${showFilters ? 'rotate-180' : ''}`} />
            </Button>
          </div>

          {/* Suggestions dropdown */}
          {showSuggestions && suggestions.length > 0 && (
            <Card>
              <CardContent className="p-3">
                <div className="text-xs text-muted-foreground mb-2">Suggestions:</div>
                <div className="flex flex-wrap gap-1">
                  {suggestions.slice(0, 8).map((suggestion, index) => (
                    <Badge
                      key={index}
                      variant="secondary"
                      className="cursor-pointer hover:bg-secondary/80"
                      onClick={() => handleSuggestionClick(suggestion)}
                    >
                      {suggestion}
                    </Badge>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}

          {/* Filter builder */}
          {showFilters && (
            <Card>
              <CardContent className="p-4">
                {renderFilterBuilder()}
              </CardContent>
            </Card>
          )}
        </CardContent>
      </Card>

      {/* Main content area */}
      <div className="flex flex-col lg:grid lg:grid-cols-4 gap-4">
        {/* Sidebar with facets and saved searches */}
        <div className="lg:col-span-1 order-2 lg:order-1">
          <Tabs defaultValue="facets" className="w-full">
            <TabsList className="grid w-full grid-cols-3">
              <TabsTrigger value="facets" className="text-xs">Facets</TabsTrigger>
              <TabsTrigger value="saved" className="text-xs">Saved</TabsTrigger>
              <TabsTrigger value="history" className="text-xs">History</TabsTrigger>
            </TabsList>
            
            <TabsContent value="facets" className="mt-4">
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-sm">Filter results</CardTitle>
                </CardHeader>
                <CardContent>
                  <ScrollArea className="h-64">
                    {renderFacets()}
                  </ScrollArea>
                </CardContent>
              </Card>
            </TabsContent>
            
            <TabsContent value="saved" className="mt-4">
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <BookOpen className="h-4 w-4" />
                    Saved Searches
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <ScrollArea className="h-64">
                    <div className="space-y-2">
                      {savedSearches.map((search) => (
                        <div
                          key={search.id}
                          className="p-2 hover:bg-muted rounded cursor-pointer"
                          onClick={() => handleExecuteSavedSearch(search)}
                        >
                          <div className="font-medium text-xs">{search.name}</div>
                          <div className="text-xs text-muted-foreground truncate">
                            {search.description || search.query}
                          </div>
                          <div className="flex items-center gap-1 mt-1">
                            <Badge variant="outline" className="text-xs">
                              {search.entityType}
                            </Badge>
                            {search.isPublic && (
                              <Badge variant="secondary" className="text-xs">Public</Badge>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </ScrollArea>
                </CardContent>
              </Card>
            </TabsContent>
            
            <TabsContent value="history" className="mt-4">
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <History className="h-4 w-4" />
                    Recent Searches
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <ScrollArea className="h-64">
                    <div className="space-y-2">
                      {searchHistory.map((item, index) => (
                        <div
                          key={index}
                          className="p-2 hover:bg-muted rounded cursor-pointer"
                          onClick={() => setQuery(item.query)}
                        >
                          <div className="text-xs truncate">{item.query}</div>
                          <div className="text-xs text-muted-foreground">
                            {item.resultCount} results • {formatDistanceToNow(new Date(item.searchedAt))} ago
                          </div>
                        </div>
                      ))}
                    </div>
                  </ScrollArea>
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        </div>

        {/* Results area */}
        <div className="lg:col-span-3 order-1 lg:order-2">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">Search results</CardTitle>
            </CardHeader>
            <CardContent>
              {isSearching ? (
                <div className="flex justify-center items-center h-32">
                  <Loader2 className="h-6 w-6 animate-spin" />
                </div>
              ) : results.length > 0 ? (
                renderSearchResults()
              ) : query.trim() || filters.length > 0 ? (
                <div className="text-center text-muted-foreground h-32 flex items-center justify-center">
                  No results found for your search criteria.
                </div>
              ) : (
                <div className="text-center text-muted-foreground h-32 flex items-center justify-center">
                  Enter a search query or apply filters to find content.
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
};

export default AdvancedSearch;
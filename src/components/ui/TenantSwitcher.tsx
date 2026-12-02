import React from 'react';
import { ChevronDown, Building2, Users } from 'lucide-react';
import { useTenant } from '@/contexts/TenantContext';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
  DropdownMenuLabel,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

interface TenantSwitcherProps {
  className?: string;
}

export const TenantSwitcher: React.FC<TenantSwitcherProps> = ({ className }) => {
  // Safely get tenant context, handle case where it's not available
  let currentTenant = null;
  let availableTenants: any[] = [];
  let switchTenant = null;
  let loading = false;
  let error = null;
  
  try {
    const tenantContext = useTenant();
    currentTenant = tenantContext.currentTenant;
    availableTenants = tenantContext.availableTenants;
    switchTenant = tenantContext.switchTenant;
    loading = tenantContext.loading;
    error = tenantContext.error;
    
  } catch (err) {
    // Don't render if tenant context is not available
    return (
      <div className={cn("flex items-center space-x-2", className)}>
        <Badge variant="outline" className="text-xs">
          Loading...
        </Badge>
      </div>
    );
  }

  if (loading) {
    return (
      <div className={cn("flex items-center space-x-2", className)}>
        <div className="animate-pulse">
          <div className="h-8 w-20 sm:w-32 bg-muted rounded"></div>
        </div>
      </div>
    );
  }

  if (error || !currentTenant) {
    // If no currentTenant but we have availableTenants, show a selector
    if (availableTenants && availableTenants.length > 0) {
      return (
        <div className={cn("flex items-center space-x-2", className)}>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                className="h-11 flex items-center space-x-2 text-xs sm:text-sm"
              >
                <Building2 className="h-4 w-4" />
                <span className="hidden sm:inline">Choose organization</span>
                <ChevronDown className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48 sm:w-64">
              <DropdownMenuLabel className="flex items-center space-x-2">
                <Users className="h-4 w-4" />
                <span>Choose organization</span>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              
              {availableTenants.map((tenant) => (
                <DropdownMenuItem
                  key={tenant.id}
                  onClick={() => switchTenant && switchTenant(tenant.id)}
                  className="flex items-center justify-between cursor-pointer"
                >
                  <div className="flex flex-col">
                    <span className="font-medium text-sm">{tenant.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {tenant.domain} • {tenant.is_active ? 'Active' : 'Inactive'}
                    </span>
                  </div>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      );
    }
    
    return (
      <div className={cn("flex items-center space-x-2", className)}>
        <Badge variant="destructive" className="text-xs">
          No organization
        </Badge>
      </div>
    );
  }

  return (
    <div className={cn("flex items-center space-x-1 sm:space-x-2", className)}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            className="h-11 flex items-center space-x-1 sm:space-x-2 text-xs sm:text-sm"
          >
            <Building2 className="h-4 w-4" />
            <div className="hidden min-w-0 flex-col items-start xl:flex">
              <span className="text-xs sm:text-sm font-medium truncate max-w-16 sm:max-w-32">
                {currentTenant.name}
              </span>
              <span className="hidden max-w-32 truncate text-xs text-muted-foreground sm:block">
                {currentTenant.domain}
              </span>
            </div>
            <ChevronDown className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48 sm:w-64">
          <DropdownMenuLabel className="flex items-center space-x-2">
            <Users className="h-4 w-4" />
            <span>Switch organization</span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          
          {availableTenants.map((tenant) => (
            <DropdownMenuItem
              key={tenant.id}
              onClick={() => switchTenant(tenant.id)}
              className={cn(
                "flex items-center justify-between cursor-pointer",
                currentTenant.id === tenant.id && "bg-accent"
              )}
            >
              <div className="flex flex-col">
                <span className="font-medium text-sm">{tenant.name}</span>
                <span className="text-xs text-muted-foreground">
                  {tenant.domain} • {tenant.is_active ? 'Active' : 'Inactive'}
                </span>
              </div>
              {currentTenant.id === tenant.id && (
                <Badge variant="default" className="text-xs">
                  Current
                </Badge>
              )}
            </DropdownMenuItem>
          ))}
          
          {availableTenants.length === 0 && (
            <DropdownMenuItem disabled>
              <span className="text-muted-foreground">No other organizations</span>
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      
      {/* Status of the selected organization (hidden on small screens) */}
      <Badge
        variant={currentTenant.is_active ? 'outline' : 'secondary'}
        className="hidden text-xs xl:inline-flex"
      >
        {currentTenant.is_active ? 'Active' : 'Inactive'}
      </Badge>
    </div>
  );
};

export default TenantSwitcher;

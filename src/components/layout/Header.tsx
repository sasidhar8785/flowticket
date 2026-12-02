
import React from 'react';
import { useNavigate } from 'react-router';
import { Button } from '@/components/ui/button';
import { UserAvatar } from '@/components/common/UserAvatar';
import { Badge } from '@/components/ui/badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useAuth } from '@/contexts/AuthContext';
import { LogOut, Settings, User, Building2, HelpCircle } from 'lucide-react';
import { SidebarTrigger } from '@/components/ui/sidebar';
import { TenantSwitcher } from '@/components/ui/TenantSwitcher';
import { ThemeToggle } from '@/components/ThemeToggle';
import { SearchBar } from '@/components/ui/SearchBar';
import { NotificationPanel } from '@/components/notifications/NotificationPanel';
import { isTenantAdmin, roleLabel } from '@/lib/permissions';

export function Header() {
  const navigate = useNavigate();
  
  // Safely get auth context, handle case where it's not available
  let user = null;
  let logout = null;
  let userRole = null;
  
  try {
    const authContext = useAuth();
    user = authContext.user;
    logout = authContext.logout;
    userRole = authContext.user?.role || null;
  } catch (error) {
    // Rendered without an auth context: show the header without user controls
  }

  const handleSignOut = async () => {
    try {
      if (logout) {
        await logout();
      }
    } catch (error) {
      console.error('Sign out error:', error);
    }
  };

  const getInitials = (firstName: string, lastName: string) => {
    return `${firstName?.charAt(0) || ''}${lastName?.charAt(0) || ''}`.toUpperCase();
  };

  const getUserName = (user: any) => {
    if (user?.first_name && user?.last_name) {
      return `${user.first_name} ${user.last_name}`;
    }
    return user?.name || user?.email || 'User';
  };

  const getRoleBadgeVariant = (role: string) => {
    switch (role) {
      case 'global_admin':
        return 'destructive';
      case 'tenant_admin':
        return 'default';
      case 'editor':
        return 'secondary';
      default:
        return 'outline';
    }
  };

  return (
    <header className="flex h-16 min-w-0 items-center justify-between gap-2 border-b bg-background px-3 sm:gap-4 sm:px-4 lg:px-6">
      <div className="flex shrink-0 items-center space-x-2 sm:space-x-4">
        <SidebarTrigger />
      </div>

      {/* Center - Search Bar */}
      <div className="mx-2 hidden min-w-0 max-w-md flex-1 sm:mx-4 sm:block">
        <SearchBar compact={false} />
      </div>

      <div className="flex min-w-0 shrink-0 items-center space-x-1 sm:space-x-4">
        {/* Mobile Search Button */}
        <div className="sm:hidden">
          <SearchBar compact={true} />
        </div>
        
        {/* Notification Bell */}
        {user && <NotificationPanel />}
        
        <ThemeToggle />
        
        {/* Tenant Switcher - show for global admins */}
        {user && userRole === 'global_admin' && (
          <div className="flex min-w-0 items-center">
            <TenantSwitcher />
          </div>
        )}
        
        {user && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" className="relative h-11 w-11 rounded-full" aria-label="Account menu">
                <UserAvatar
                  avatarUrl={user.avatar_url}
                  version={user.avatar_updated_at}
                  initials={getInitials(user.first_name || '', user.last_name || '') || (user.email || 'U').charAt(0).toUpperCase()}
                  className="h-9 w-9"
                />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-56" align="end" forceMount>
              <DropdownMenuLabel className="font-normal">
                <div className="flex flex-col space-y-1">
                  <p className="text-sm font-medium leading-none">{getUserName(user)}</p>
                  <p className="text-xs leading-none text-muted-foreground">
                    {user.email}
                  </p>
                  <div className="flex items-center space-x-2 pt-2">
                    <Badge variant={getRoleBadgeVariant(userRole || 'viewer')}>
                      {roleLabel(userRole)}
                    </Badge>
                  </div>
                </div>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => navigate('/profile')} className="cursor-pointer">
                <User className="mr-2 h-4 w-4" />
                <span>Profile</span>
              </DropdownMenuItem>
              {isTenantAdmin(userRole) && (
                <DropdownMenuItem onClick={() => navigate('/settings')} className="cursor-pointer">
                  <Settings className="mr-2 h-4 w-4" />
                  <span>Settings</span>
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={() => navigate('/help')} className="cursor-pointer">
                <HelpCircle className="mr-2 h-4 w-4" />
                <span>Help & docs</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={handleSignOut}>
                <LogOut className="mr-2 h-4 w-4" />
                <span>Log out</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </header>
  );
}

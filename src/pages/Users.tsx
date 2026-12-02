
import { useEffect, useMemo, useRef, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ImportExportButtons } from '@/components/data-import/ImportExportButtons';
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UserForm, UserFormValues } from "@/components/users/UserForm";
import { DeleteUserDialog } from "@/components/users/DeleteUserDialog";
import { UserAnalytics } from "@/components/users/UserAnalytics";
import { Plus, Pencil, Trash2, AlertCircle, Building2, Users as UsersIcon, BarChart3, Download, UserCheck, UserX, Mail } from "lucide-react";
import { apiClient } from '@/lib/api-client';
import { tenantService } from '@/services/TenantService';
import { useAuth } from "@/contexts/AuthContext";
import { useEffectiveTenant } from "@/hooks/useTenant";
import { toast } from "@/hooks/use-toast";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { PendingInvitations } from "@/components/users/PendingInvitations";
import { InviteLinkDialog } from "@/components/users/InviteLinkDialog";
import { ListToolbar, FilterSelect, ListPagination, ListEmptyState, type FilterChip } from "@/components/list";
import { useUrlListState } from "@/hooks/useUrlListState";
import type { ListStateOptions } from "@/lib/list-state";
import { deliveryLink, deliveryNotice, type InviteDelivery } from "@/components/users/inviteDelivery";

const ROLE_FILTERS = [
  { value: "global_admin", label: "Global admin" },
  { value: "tenant_admin", label: "Tenant admin" },
  { value: "admin", label: "Admin" },
  { value: "agent", label: "Agent" },
  { value: "viewer", label: "Customer" },
];
const STATUS_FILTERS = [
  { value: "active", label: "Active" },
  { value: "inactive", label: "Inactive" },
];
const SORT_OPTIONS = [
  { value: "joined_at:desc", label: "Newest members first" },
  { value: "joined_at:asc", label: "Oldest members first" },
  { value: "name:asc", label: "Name A to Z" },
  { value: "name:desc", label: "Name Z to A" },
  { value: "last_login:desc", label: "Signed in most recently" },
  { value: "last_login:asc", label: "Signed in longest ago" },
];
const LIST_OPTIONS: ListStateOptions = {
  filters: { role: { allowed: ROLE_FILTERS.map((r) => r.value) }, status: { allowed: ["active", "inactive"] } },
  sorts: ["joined_at", "name", "email", "role", "last_login"],
  defaultSort: "joined_at",
  defaultDir: "desc",
  defaultSize: 25,
};

const csvCell = (value: unknown) => {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

// The stored role value for a customer is "viewer"; people always see "Customer".
const roleLabel = (role: string) =>
  (role === "viewer" ? "customer" : role)
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");

const formatDate = (value?: string | null, withTime = false) => {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
  });
};

const Users = () => {
  const { tenantId, tenantName } = useEffectiveTenant();
  const { user: currentUser } = useAuth();

  const [users, setUsers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const list = useUrlListState(LIST_OPTIONS);
  const { state } = list;
  const [total, setTotal] = useState(0);
  const [roleCounts, setRoleCounts] = useState<Record<string, number>>({});
  // everyone in the tenant, loaded when the Insights tab is opened
  const [everyone, setEveryone] = useState<any[] | null>(null);
  // people picked on earlier pages stay selectable for "Email selected"
  const knownUsers = useRef(new Map<string, any>());
  const [selectedUser, setSelectedUser] = useState<any | null>(null);
  const [isCreateDialogOpen, setIsCreateDialogOpen] = useState(false);
  const [isEditDialogOpen, setIsEditDialogOpen] = useState(false);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [selectedUsers, setSelectedUsers] = useState<string[]>([]);
  const [invitesRefreshKey, setInvitesRefreshKey] = useState(0);
  const [inviteLink, setInviteLink] = useState<{ link: string; notice: string; email: string } | null>(null);

  useEffect(() => {
    document.title = "Users | FlowTicket";
  }, []);

  const toMember = (member: any) => ({
    id: member.id,
    name: member.name || member.email || "Unknown",
    email: member.email || "",
    role: member.role,
    avatar: "",
    isActive: member.is_active,
    lastLogin: member.last_login,
    joinedAt: member.joined_at,
  });

  // The old link format used ?search=
  const legacySearch = useRef(new URLSearchParams(window.location.search).get("search") || "");
  useEffect(() => {
    if (legacySearch.current && !state.q) list.setQuery(legacySearch.current);
    legacySearch.current = "";
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchUsers = async () => {
    if (!tenantId) return;
    setLoading(true);
    setLoadError(null);
    try {
      const result = await tenantService.queryTenantMembers({
        q: state.q,
        role: state.filters.role,
        status: state.filters.status,
        sort: state.sort,
        dir: state.dir,
        page: state.page,
        limit: state.size,
      });
      const rows = result.members.map(toMember);
      rows.forEach((row) => knownUsers.current.set(row.id, row));
      setUsers(rows);
      setTotal(result.total);
      setRoleCounts(result.counts);
    } catch (error) {
      console.error("Failed to load users:", error);
      setUsers([]);
      setTotal(0);
      setLoadError("We couldn't load your users. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (tenantId) {
      fetchUsers();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId, state.q, state.filters.role, state.filters.status, state.sort, state.dir, state.page, state.size]);

  // A page that no longer exists (people were removed, or a stale link): go to the last one
  useEffect(() => {
    if (!loading && !loadError && total > 0 && users.length === 0 && state.page > 1) list.setPage(Math.max(1, Math.ceil(total / state.size)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, total, users.length]);

  // Everyone (for the Insights tab), fetched in pages of 200
  const loadEveryone = async () => {
    const all: any[] = [];
    for (let page = 1; page <= 25; page++) {
      const result = await tenantService.queryTenantMembers({ page, limit: 200 });
      all.push(...result.members.map(toMember));
      if (all.length >= result.total || result.members.length === 0) break;
    }
    setEveryone(all);
  };

  // The rows on screen come from the server already filtered, sorted and paged
  const filteredUsers = users;

  // Bulk operations
  const handleSelectAll = (checked: boolean) => {
    setSelectedUsers((prev) => {
      const pageIds = filteredUsers.map((u) => u.id);
      return checked ? [...new Set([...prev, ...pageIds])] : prev.filter((id) => !pageIds.includes(id));
    });
  };

  const handleSelectUser = (userId: string, checked: boolean) => {
    setSelectedUsers((prev) => (checked ? [...prev, userId] : prev.filter((id) => id !== userId)));
  };

  const handleBulkExport = async () => {
    let usersToExport: any[] = [];
    if (selectedUsers.length > 0) {
      usersToExport = selectedUsers.map((id) => knownUsers.current.get(id)).filter(Boolean);
    } else {
      // everyone that matches the current search and filters, not only the page on screen
      try {
        for (let page = 1; page <= 25; page++) {
          const result = await tenantService.queryTenantMembers({ q: state.q, role: state.filters.role, status: state.filters.status, sort: state.sort, dir: state.dir, page, limit: 200 });
          usersToExport.push(...result.members.map(toMember));
          if (usersToExport.length >= result.total || result.members.length === 0) break;
        }
      } catch {
        toast({ title: "Couldn't export", description: "We couldn't load the users. Try again.", variant: "destructive" });
        return;
      }
    }
    if (usersToExport.length === 0) {
      toast({ title: "Nothing to export", description: "There are no users to export yet." });
      return;
    }

    const csvContent = [
      ["Name", "Email", "Role", "Status", "Last login", "Joined"].map(csvCell).join(","),
      ...usersToExport.map((u) =>
        [
          u.name,
          u.email,
          u.role,
          u.isActive ? "Active" : "Inactive",
          u.lastLogin || "Never",
          u.joinedAt || "",
        ]
          .map(csvCell)
          .join(",")
      ),
    ].join("\n");

    const blob = new Blob([csvContent], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `users-${new Date().toISOString().split("T")[0]}.csv`;
    a.click();
    URL.revokeObjectURL(url);

    toast({ title: "Export ready", description: `${usersToExport.length} users saved to CSV.` });
  };

  const handleBulkEmail = () => {
    const emails = selectedUsers
      .map((id) => knownUsers.current.get(id)?.email)
      .filter(Boolean)
      .join(",");
    window.location.href = `mailto:${emails}`;
  };

  const handleInviteUser = async ({ email, role }: UserFormValues) => {
    let delivery: InviteDelivery | undefined;
    try {
      const result = await apiClient.request<{ delivery?: InviteDelivery }>("/api/tenant/invite", {
        method: "POST",
        body: JSON.stringify({ email, role }),
      });
      delivery = result?.delivery;
    } catch (error) {
      throw new Error(error instanceof Error && error.message ? error.message : "We couldn't send the invite. Try again.");
    }
    setInvitesRefreshKey((key) => key + 1);
    const link = deliveryLink(delivery);
    if (delivery && delivery.status !== "sent") {
      // Email isn't set up (or failed): the admin gets the link to pass on by hand.
      if (link) setInviteLink({ link, notice: deliveryNotice(delivery), email });
      toast({
        title: "Invitation created, but not emailed",
        description: link ? `Copy the link and send it to ${email} yourself.` : deliveryNotice(delivery),
        variant: link ? undefined : "destructive",
      });
    } else {
      toast({ title: "Invite sent", description: `${email} was invited as ${roleLabel(role)}.` });
    }
    fetchUsers();
  };

  const handleUpdateUser = async ({ role }: UserFormValues) => {
    if (!selectedUser || !tenantId) return;

    // Check if trying to assign tenant_admin and if limit would be exceeded
    if (role === "tenant_admin") {
      const currentAdminCount = roleCounts.tenant_admin ?? 0;
      const isChangingFromAdmin = selectedUser.role === "tenant_admin";
      const newAdminCount = isChangingFromAdmin ? currentAdminCount : currentAdminCount + 1;
      if (newAdminCount > 2) {
        throw new Error("An organization can have at most 2 tenant admins.");
      }
    }

    try {
      await tenantService.updateUserRole(tenantId, selectedUser.id, role);
    } catch (error) {
      console.error("Error updating user:", error);
      throw new Error("We couldn't update this role. Try again.");
    }
    setUsers((prev) => prev.map((user) => (user.id === selectedUser.id ? { ...user, role } : user)));
    setEveryone(null);
    fetchUsers();
    setSelectedUser(null);
    toast({ title: "Role updated", description: `${selectedUser.name} is now ${roleLabel(role)}.` });
  };

  const handleDeleteUser = async () => {
    if (!selectedUser || !tenantId) return;
    try {
      await tenantService.removeUserFromTenant(tenantId, selectedUser.id);
      setUsers((prev) => prev.filter((user) => user.id !== selectedUser.id));
      setSelectedUsers((prev) => prev.filter((id) => id !== selectedUser.id));
      setEveryone(null);
      fetchUsers();
      toast({ title: "User removed", description: `${selectedUser.name} no longer has access.` });
    } catch (error) {
      console.error("Error removing user:", error);
      toast({
        title: "Couldn't remove user",
        description: "Something went wrong. Try again.",
        variant: "destructive",
      });
    } finally {
      setIsDeleteDialogOpen(false);
      setSelectedUser(null);
    }
  };

  const getRoleBadgeVariant = (role: string) => {
    switch (role) {
      case "global_admin":
      case "tenant_admin":
        return "destructive" as const;
      case "admin":
        return "default" as const;
      case "agent":
        return "secondary" as const;
      default:
        return "outline" as const;
    }
  };

  const canEditUser = (user: any) => {
    if (!currentUser) return false;
    // Nobody changes their own role or removes themselves here
    if (user.id === currentUser.id) return false;
    // Global admins can edit anyone
    if (currentUser.role === "global_admin") return true;
    // Admins can edit non-global-admins in their tenant
    if ((currentUser.role === "tenant_admin" || currentUser.role === "admin") && user.role !== "global_admin") return true;
    return false;
  };

  const tenantAdminCount = roleCounts.tenant_admin ?? 0;

  const chips = useMemo<FilterChip[]>(() => {
    const out: FilterChip[] = [];
    if (state.q) out.push({ key: "q", label: `Search: “${state.q}”`, onRemove: () => list.setQuery("") });
    if (state.filters.role) out.push({ key: "role", label: `Role: ${ROLE_FILTERS.find((r) => r.value === state.filters.role)?.label ?? state.filters.role}`, onRemove: () => list.setFilter("role", "") });
    if (state.filters.status) out.push({ key: "status", label: `Status: ${state.filters.status === "active" ? "Active" : "Inactive"}`, onRemove: () => list.setFilter("status", "") });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.q, state.filters.role, state.filters.status]);

  const getInitials = (name: string) =>
    name
      .split(" ")
      .map((part) => part[0])
      .join("")
      .slice(0, 2)
      .toUpperCase();

  const canInvite = currentUser && ["global_admin", "tenant_admin", "admin"].includes(currentUser.role);

  return (
    <div className="page-wide space-y-6 py-2">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Users</h1>
          <p className="text-muted-foreground">Manage who has access to your organization and what they can do.</p>
          {tenantName && (
            <p className="mt-1 text-sm text-muted-foreground">
              <Building2 className="mr-1 inline h-4 w-4" aria-hidden="true" />
              {tenantName}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {selectedUsers.length > 0 && (
            <div className="flex items-center gap-2 rounded-lg bg-muted px-3 py-1">
              <span className="text-sm font-medium">{selectedUsers.length} selected</span>
              <Button variant="ghost" size="icon" className="h-11 w-11" onClick={handleBulkEmail} aria-label="Email selected users">
                <Mail className="h-4 w-4" />
              </Button>
              <Button variant="ghost" className="h-11" onClick={() => setSelectedUsers([])}>
                Clear
              </Button>
            </div>
          )}
          <ImportExportButtons entityId="users" showExport={false} onImported={() => fetchUsers()} />
          <Button variant="outline" className="h-11" onClick={handleBulkExport}>
            <Download className="mr-2 h-4 w-4" aria-hidden="true" />
            Export
          </Button>
          {canInvite && (
            <Button className="h-11" onClick={() => setIsCreateDialogOpen(true)}>
              <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
              Invite user
            </Button>
          )}
        </div>
      </div>

      <Tabs defaultValue="users" className="space-y-4" onValueChange={(tab) => { if (tab === "analytics" && everyone === null) loadEveryone().catch(() => setEveryone(users)); }}>
        <TabsList>
          <TabsTrigger value="users" className="flex items-center gap-2">
            <UsersIcon className="h-4 w-4" aria-hidden="true" />
            Members
          </TabsTrigger>
          <TabsTrigger value="analytics" className="flex items-center gap-2">
            <BarChart3 className="h-4 w-4" aria-hidden="true" />
            Insights
          </TabsTrigger>
        </TabsList>

        <TabsContent value="users" className="space-y-4">
          {canInvite && <PendingInvitations refreshKey={invitesRefreshKey} />}
          <Card>
            <CardHeader>
              <CardTitle>Members</CardTitle>
              <CardDescription>Everyone with access to this organization</CardDescription>
              <div className="space-y-3 pt-2">
                <ListToolbar
                  query={state.q}
                  onQueryChange={list.setQuery}
                  searchLabel="Search users by name or email"
                  searchPlaceholder="Search by name or email"
                  chips={chips}
                  onClearAll={list.clearFilters}
                  actions={
                    <Select value={`${state.sort}:${state.dir}`} onValueChange={(v) => { const [field, dir] = v.split(":"); list.setSort(field, dir as "asc" | "desc"); }}>
                      <SelectTrigger className="h-11 w-full sm:w-[15rem]" aria-label="Sort users">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {SORT_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                        {!SORT_OPTIONS.some((o) => o.value === `${state.sort}:${state.dir}`) && (
                          <SelectItem value={`${state.sort}:${state.dir}`}>{state.sort} ({state.dir})</SelectItem>
                        )}
                      </SelectContent>
                    </Select>
                  }
                >
                  <FilterSelect label="Role" anyLabel="All roles" value={state.filters.role} onChange={(v) => list.setFilter("role", v)} options={ROLE_FILTERS} />
                  <FilterSelect label="Status" anyLabel="Any status" value={state.filters.status} onChange={(v) => list.setFilter("status", v)} options={STATUS_FILTERS} />
                </ListToolbar>
                <div className="flex items-center space-x-2">
                  <Checkbox
                    id="selectAll"
                    checked={filteredUsers.length > 0 && filteredUsers.every((u) => selectedUsers.includes(u.id))}
                    onCheckedChange={(checked) => handleSelectAll(checked === true)}
                  />
                  <label htmlFor="selectAll" className="text-sm text-muted-foreground">
                    Select everyone on this page
                  </label>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {tenantAdminCount >= 2 && (
                <Alert className="mb-4">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription>
                    You have reached the limit of 2 tenant admins. Change an existing tenant admin's role before assigning another.
                  </AlertDescription>
                </Alert>
              )}

              {loadError && (
                <Alert variant="destructive" className="mb-4">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                    <span>{loadError}</span>
                    <Button variant="outline" size="sm" className="h-11" onClick={fetchUsers}>
                      Try again
                    </Button>
                  </AlertDescription>
                </Alert>
              )}

              <div className={`grid gap-3 transition-opacity 2xl:grid-cols-2 [&>*:only-child]:col-span-full ${loading && users.length > 0 ? "opacity-60" : ""}`} aria-busy={loading}>
                {loading && users.length === 0 ? (
                  <div role="status" className="py-12 text-center text-muted-foreground">
                    Loading users…
                  </div>
                ) : filteredUsers.length === 0 && !loadError ? (
                  <ListEmptyState
                    filtered={chips.length > 0}
                    onClear={list.clearFilters}
                    icon={<UsersIcon className="h-12 w-12" aria-hidden="true" />}
                    title="No users yet"
                    hint="Invite your first teammate to get started."
                    noun="users"
                  />
                ) : (
                  filteredUsers.map((user) => (
                    <div
                      key={user.id}
                      className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4 transition-colors hover:bg-muted/50 ${
                        selectedUsers.includes(user.id) ? "border-primary/30 bg-primary/5" : ""
                      }`}
                    >
                      <div className="flex min-w-0 items-center space-x-4">
                        <Checkbox
                          aria-label={`Select ${user.name}`}
                          checked={selectedUsers.includes(user.id)}
                          onCheckedChange={(checked) => handleSelectUser(user.id, checked === true)}
                        />
                        <Avatar className="h-11 w-11">
                          <AvatarImage src={user.avatar} alt="" />
                          <AvatarFallback className="text-sm font-medium">{getInitials(user.name)}</AvatarFallback>
                        </Avatar>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <div className="truncate font-medium">{user.name}</div>
                            <Badge variant={getRoleBadgeVariant(user.role)} className="text-xs">
                              {roleLabel(user.role)}
                            </Badge>
                            <Badge variant="outline" className={user.isActive ? "border-green-600 text-green-700 dark:text-green-400" : "text-muted-foreground"}>
                              {user.isActive ? "Active" : "Inactive"}
                            </Badge>
                          </div>
                          <div className="truncate text-sm text-muted-foreground">{user.email}</div>
                          <div className="text-xs text-muted-foreground">
                            Last login: {formatDate(user.lastLogin, true) || "Never"}
                            {formatDate(user.joinedAt) && <> · Joined {formatDate(user.joinedAt)}</>}
                          </div>
                        </div>
                      </div>
                      {canEditUser(user) && (
                        <div className="flex items-center gap-2">
                          <Button
                            variant="outline"
                            size="icon"
                            className="h-11 w-11"
                            aria-label={`Change role for ${user.name}`}
                            onClick={() => {
                              setSelectedUser(user);
                              setIsEditDialogOpen(true);
                            }}
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="outline"
                            size="icon"
                            className="h-11 w-11 text-destructive hover:text-destructive"
                            aria-label={`Remove ${user.name}`}
                            onClick={() => {
                              setSelectedUser(user);
                              setIsDeleteDialogOpen(true);
                            }}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
              {!loadError && <ListPagination page={state.page} size={state.size} total={total} onPageChange={list.setPage} onSizeChange={list.setSize} noun="users" className="mt-4" />}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="analytics">
          <UserAnalytics users={everyone ?? users} />
        </TabsContent>
      </Tabs>

      <UserForm open={isCreateDialogOpen} onOpenChange={setIsCreateDialogOpen} onSave={handleInviteUser} />
      {inviteLink && (
        <InviteLinkDialog
          open
          onOpenChange={(open) => {
            if (!open) setInviteLink(null);
          }}
          title="Copy the invitation link"
          notice={inviteLink.notice}
          link={inviteLink.link}
          recipient={inviteLink.email}
        />
      )}
      <UserForm
        open={isEditDialogOpen}
        onOpenChange={(open) => {
          setIsEditDialogOpen(open);
          if (!open) setSelectedUser(null);
        }}
        onSave={handleUpdateUser}
        user={selectedUser}
      />

      <DeleteUserDialog
        userName={selectedUser?.name || ""}
        open={isDeleteDialogOpen}
        onOpenChange={(open) => {
          setIsDeleteDialogOpen(open);
          if (!open) setSelectedUser(null);
        }}
        onDelete={handleDeleteUser}
      />
    </div>
  );
};

export default Users;

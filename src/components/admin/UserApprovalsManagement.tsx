import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/common/appToast";
import { apiClient } from "@/lib/api-client";
import { CheckCircle, XCircle, Clock, User, Mail, Building, RefreshCw, Filter } from "lucide-react";
import { InviteLinkDialog } from "@/components/users/InviteLinkDialog";
import { deliveryLink, deliveryNotice, type InviteDelivery } from "@/components/users/inviteDelivery";
import { getErrorMessage } from '@/lib/form-errors';

interface UserApproval {
  id: string;
  email: string;
  name: string;
  company?: string;
  tenant_id: string;
  status: 'pending' | 'approved' | 'rejected';
  requested_role: string;
  plan?: string;
  requested_at: string;
  rejection_reason?: string;
  processed_at?: string;
  tenants: {
    name: string;
    domain: string;
  };
}

export const UserApprovalsManagement: React.FC = () => {
  const [approvals, setApprovals] = useState<UserApproval[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedApproval, setSelectedApproval] = useState<UserApproval | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [actionLoading, setActionLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string>('pending');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [setPasswordLink, setSetPasswordLink] = useState<{ email: string; link: string; notice: string } | null>(null);

  const fetchApprovals = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const queryParams = statusFilter && statusFilter !== 'all' ? `?status=${statusFilter}` : '';
      const response = await apiClient.get(`/api/users/approvals${queryParams}`);
      
      // apiClient unwraps the {success, data} envelope; accept either shape.
      const rows = Array.isArray(response) ? response : response?.data;
      setApprovals(Array.isArray(rows) ? rows : []);
    } catch (error: any) {
      console.error('Error fetching approvals:', error);
      setLoadError(getErrorMessage(error, "Couldn't load approval requests."));
      setApprovals([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchApprovals();
  }, [statusFilter]);

  const handleApprove = async (approvalId: string) => {
    setActionLoading(true);
    try {
      const response = await apiClient.post(`/api/users/approvals/${approvalId}/approve`, {});
      const approved = approvals.find(a => a.id === approvalId);
      // Unwrapped payload: { userId, email, name, role, delivery }. No password is ever returned.
      const payload = response?.data ?? response;
      const delivery: InviteDelivery | undefined = payload?.delivery;
      const link = deliveryLink(delivery);
      if (delivery && delivery.status !== 'sent' && link) {
        // Email isn't set up (or failed): the admin passes the set-password link on by hand.
        setSetPasswordLink({ email: approved?.email || payload?.email || '', link, notice: deliveryNotice(delivery) });
      } else if (delivery && delivery.status !== 'sent') {
        toast.error('User approved, but no email was sent', deliveryNotice(delivery) || 'Ask them to use "Forgot password" on the sign-in page.');
      } else {
        toast.success('User approved', `A link to set a password was emailed to ${approved?.email || 'them'}.`);
      }
      await fetchApprovals();
    } catch (error: any) {
      console.error('Error approving user:', error);
      toast.error("Couldn't approve this user", getErrorMessage(error, 'Try again.'));
    } finally {
      setActionLoading(false);
    }
  };

  const handleReject = async (approvalId: string, reason: string) => {
    setActionLoading(true);
    try {
      const response = await apiClient.post(`/api/users/approvals/${approvalId}/reject`, { reason });
      
      if (response.success) {
        toast.success('Request rejected');
        await fetchApprovals();
        setSelectedApproval(null);
        setRejectionReason('');
      } else {
        throw new Error(response.error || 'Failed to reject user');
      }
    } catch (error: any) {
      console.error('Error rejecting user:', error);
      toast.error("Couldn't reject this request", getErrorMessage(error, 'Try again.'));
    } finally {
      setActionLoading(false);
    }
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'pending':
        return <Badge variant="outline" className="border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400"><Clock className="w-3 h-3 mr-1" aria-hidden="true" />Pending</Badge>;
      case 'approved':
        return <Badge variant="outline" className="border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"><CheckCircle className="w-3 h-3 mr-1" aria-hidden="true" />Approved</Badge>;
      case 'rejected':
        return <Badge variant="destructive"><XCircle className="w-3 h-3 mr-1" aria-hidden="true" />Rejected</Badge>;
      default:
        return <Badge variant="outline">{status}</Badge>;
    }
  };

  const getRoleBadge = (role: string) => {
    return (
      <Badge variant={role === 'global_admin' || role === 'tenant_admin' || role === 'admin' ? 'default' : 'secondary'} className="capitalize">
        {role.replace(/_/g, ' ')}
      </Badge>
    );
  };

  return (
    <>
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle>User approvals</CardTitle>
              <CardDescription>
                People who asked to join your organization
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger aria-label="Filter by status" className="min-h-[44px] w-[150px]">
                  <Filter className="w-4 h-4 mr-2" aria-hidden="true" />
                  <SelectValue placeholder="Filter" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All statuses</SelectItem>
                  <SelectItem value="pending">Pending</SelectItem>
                  <SelectItem value="approved">Approved</SelectItem>
                  <SelectItem value="rejected">Rejected</SelectItem>
                </SelectContent>
              </Select>
              <Button variant="outline" className="min-h-[44px]" onClick={fetchApprovals} disabled={loading}>
                <RefreshCw className={`h-4 w-4 mr-1 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
                Refresh
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div role="status" className="text-center py-8 text-muted-foreground">
              <RefreshCw className="h-6 w-6 animate-spin mx-auto mb-2" aria-hidden="true" />
              Loading approval requests…
            </div>
          ) : loadError ? (
            <div className="text-center py-8 space-y-3">
              <p role="alert" className="text-sm text-destructive">{loadError}</p>
              <Button variant="outline" className="min-h-[44px]" onClick={fetchApprovals}>Try again</Button>
            </div>
          ) : (
            <div className="space-y-4">
              {approvals.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground">
                  <User className="h-10 w-10 mx-auto mb-2 opacity-50" aria-hidden="true" />
                  <p>{statusFilter !== 'all' ? `No ${statusFilter} requests.` : 'No requests yet.'}</p>
                </div>
              ) : (
                approvals.map((approval) => (
                  <div key={approval.id} className="flex flex-wrap items-center justify-between gap-3 p-4 border rounded-lg hover:bg-muted/50 transition-colors">
                    <div className="flex items-center space-x-4">
                      <Avatar className="h-10 w-10">
                        <AvatarFallback className="bg-primary/10">
                          {approval.name?.split(' ').map(n => n[0]).join('').toUpperCase() || 'U'}
                        </AvatarFallback>
                      </Avatar>
                      <div>
                        <div className="font-medium flex items-center gap-2">
                          {approval.name}
                          {getRoleBadge(approval.requested_role)}
                        </div>
                        <div className="text-sm text-muted-foreground flex items-center gap-2">
                          <Mail className="h-3 w-3" />
                          {approval.email}
                        </div>
                        <div className="text-sm text-muted-foreground flex items-center gap-2">
                          <Building className="h-3 w-3" />
                          {approval.tenants?.name || approval.company || 'Unknown'} 
                          {approval.tenants?.domain && <span className="text-xs">({approval.tenants.domain})</span>}
                        </div>
                        <div className="text-xs text-muted-foreground mt-1">
                          Requested {new Date(approval.requested_at).toLocaleDateString()} at {new Date(approval.requested_at).toLocaleTimeString()}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center space-x-3">
                      {getStatusBadge(approval.status)}
                      {approval.status === 'pending' && (
                        <div className="flex space-x-2">
                          <Button
                            className="min-h-[44px]"
                            onClick={() => handleApprove(approval.id)}
                            disabled={actionLoading}
                          >
                            <CheckCircle className="h-4 w-4 mr-1" aria-hidden="true" />
                            Approve
                          </Button>
                          <Button
                            variant="outline"
                            className="min-h-[44px]"
                            onClick={() => setSelectedApproval(approval)}
                            disabled={actionLoading}
                          >
                            <XCircle className="h-4 w-4 mr-1" aria-hidden="true" />
                            Reject
                          </Button>
                        </div>
                      )}
                      {approval.status === 'rejected' && approval.rejection_reason && (
                        <div className="text-xs text-muted-foreground max-w-xs truncate" title={approval.rejection_reason}>
                          Reason {approval.rejection_reason}
                        </div>
                      )}
                      {approval.status === 'approved' && approval.processed_at && (
                        <div className="text-xs text-muted-foreground">
                          Approved {new Date(approval.processed_at).toLocaleDateString()}
                        </div>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Rejection Dialog */}
      <Dialog open={!!selectedApproval} onOpenChange={() => setSelectedApproval(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject request</DialogTitle>
            <DialogDescription>
              Add a reason for rejecting {selectedApproval?.name}'s request.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="p-3 bg-muted rounded-lg">
              <div className="text-sm font-medium">{selectedApproval?.name}</div>
              <div className="text-xs text-muted-foreground">{selectedApproval?.email}</div>
              <div className="text-xs text-muted-foreground">
                Requested role: {selectedApproval?.requested_role?.replace(/_/g, ' ')}
              </div>
            </div>
            <Textarea
              aria-label="Reason for rejecting"
              placeholder="Reason"
              value={rejectionReason}
              onChange={(e) => setRejectionReason(e.target.value)}
              rows={3}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" className="min-h-[44px]" onClick={() => setSelectedApproval(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              className="min-h-[44px]"
              onClick={() => selectedApproval && handleReject(selectedApproval.id, rejectionReason)}
              disabled={actionLoading || !rejectionReason.trim()}
            >
              Reject request
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Email isn't set up: the admin passes the one-time set-password link on by hand */}
      {setPasswordLink && (
        <InviteLinkDialog
          open
          onOpenChange={(open) => { if (!open) setSetPasswordLink(null); }}
          title="User approved"
          notice={setPasswordLink.notice}
          link={setPasswordLink.link}
          recipient={setPasswordLink.email || undefined}
        />
      )}
    </>
  );
};

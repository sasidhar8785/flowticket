import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Mail, RefreshCw, Send, X } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { apiClient } from "@/lib/api-client";
import { toast } from "@/hooks/use-toast";
import { useConfirm } from "@/components/common/ConfirmDialog";
import { InviteLinkDialog } from "@/components/users/InviteLinkDialog";
import { deliveryLink, deliveryNotice, type InviteDelivery } from "@/components/users/inviteDelivery";

interface PendingInvitation {
  id: string;
  email: string;
  role: string;
  invited_at: string;
  expires_at: string;
  expired: boolean;
  last_sent_at?: string | null;
  send_count?: number;
  invited_by_name?: string | null;
}

const roleLabel = (role: string) =>
  ({ tenant_admin: "Admin", admin: "Admin", agent: "Agent", viewer: "Customer" } as Record<string, string>)[role] ||
  role.charAt(0).toUpperCase() + role.slice(1).replace(/_/g, " ");

const formatDate = (value?: string | null) => {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
};

interface PendingInvitationsProps {
  /** Bump to reload (e.g. after a new invitation was sent). */
  refreshKey?: number;
}

/** Pending invitations of the organization with resend and revoke. Only render it for admins. */
export const PendingInvitations = ({ refreshKey = 0 }: PendingInvitationsProps) => {
  const [invites, setInvites] = useState<PendingInvitation[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [linkDialog, setLinkDialog] = useState<{ link: string; notice: string; email: string } | null>(null);
  const { confirm, confirmDialog } = useConfirm();

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const rows = await apiClient.get<PendingInvitation[]>("/api/tenant/invitations");
      setInvites(Array.isArray(rows) ? rows : []);
    } catch (error) {
      console.error("Failed to load invitations:", error);
      setInvites([]);
      setLoadError("We couldn't load pending invitations. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  const resend = async (invite: PendingInvitation) => {
    setBusyId(invite.id);
    try {
      const result = await apiClient.post<{ delivery?: InviteDelivery }>(`/api/tenant/invitations/${invite.id}/resend`);
      const delivery = result?.delivery;
      const link = deliveryLink(delivery);
      if (delivery?.status === "sent") {
        toast({ title: "Invitation sent again", description: `A new link was emailed to ${invite.email}. The previous link no longer works.` });
      } else if (link) {
        setLinkDialog({ link, notice: deliveryNotice(delivery), email: invite.email });
      } else {
        toast({ title: "New link created, but not sent", description: deliveryNotice(delivery) || "The email could not be sent.", variant: "destructive" });
      }
      await load();
    } catch (error) {
      toast({
        title: "Couldn't resend the invitation",
        description: error instanceof Error && error.message ? error.message : "Try again.",
        variant: "destructive",
      });
    } finally {
      setBusyId(null);
    }
  };

  const revoke = async (invite: PendingInvitation) => {
    const confirmed = await confirm({
      title: `Revoke the invitation for ${invite.email}?`,
      description: "Their link will stop working immediately. You can invite them again later.",
      confirmLabel: "Revoke invitation",
      destructive: true,
    });
    if (!confirmed) return;
    setBusyId(invite.id);
    try {
      await apiClient.delete(`/api/tenant/invitations/${invite.id}`);
      setInvites((prev) => prev.filter((i) => i.id !== invite.id));
      toast({ title: "Invitation revoked", description: `${invite.email} can no longer use their link.` });
    } catch (error) {
      toast({
        title: "Couldn't revoke the invitation",
        description: error instanceof Error && error.message ? error.message : "Try again.",
        variant: "destructive",
      });
    } finally {
      setBusyId(null);
    }
  };

  // Nothing to show and nothing wrong: stay out of the way.
  if (!loading && !loadError && invites.length === 0) return null;

  return (
    <>
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>Pending invitations</CardTitle>
              <CardDescription>People who were invited but haven't joined yet</CardDescription>
            </div>
            <Button variant="outline" className="h-11" onClick={load} disabled={loading}>
              <RefreshCw className={`mr-2 h-4 w-4 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
              Refresh
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {loadError && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                <span>{loadError}</span>
                <Button variant="outline" size="sm" className="h-11" onClick={load}>
                  Try again
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {loading && invites.length === 0 ? (
            <div role="status" className="py-6 text-center text-muted-foreground">
              Loading invitations…
            </div>
          ) : (
            <ul className="space-y-3">
              {invites.map((invite) => {
                const busy = busyId === invite.id;
                return (
                  <li key={invite.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <Mail className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span className="truncate font-medium">{invite.email}</span>
                        <Badge variant="secondary">{roleLabel(invite.role)}</Badge>
                        {invite.expired && (
                          <Badge variant="outline" className="border-amber-500/40 text-amber-700 dark:text-amber-400">
                            Expired
                          </Badge>
                        )}
                      </div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        Invited {formatDate(invite.invited_at)}
                        {invite.invited_by_name ? ` by ${invite.invited_by_name}` : ""}
                        {" · "}
                        {invite.expired ? `Expired ${formatDate(invite.expires_at)}` : `Expires ${formatDate(invite.expires_at)}`}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button variant="outline" className="h-11" disabled={busy} onClick={() => resend(invite)} aria-label={`Resend invitation to ${invite.email}`}>
                        <Send className="mr-2 h-4 w-4" aria-hidden="true" />
                        {busy ? "Working…" : "Resend"}
                      </Button>
                      <Button
                        variant="outline"
                        className="h-11 text-destructive hover:text-destructive"
                        disabled={busy}
                        onClick={() => revoke(invite)}
                        aria-label={`Revoke invitation for ${invite.email}`}
                      >
                        <X className="mr-2 h-4 w-4" aria-hidden="true" />
                        Revoke
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      {linkDialog && (
        <InviteLinkDialog
          open
          onOpenChange={(open) => {
            if (!open) setLinkDialog(null);
          }}
          title="Copy the invitation link"
          notice={linkDialog.notice}
          link={linkDialog.link}
          recipient={linkDialog.email}
        />
      )}
      {confirmDialog}
    </>
  );
};

export default PendingInvitations;

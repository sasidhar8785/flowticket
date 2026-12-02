import { useState } from 'react';
import { UserForm, type UserFormValues } from '@/components/users/UserForm';
import { InviteLinkDialog } from '@/components/users/InviteLinkDialog';
import { deliveryLink, deliveryNotice, type InviteDelivery } from '@/components/users/inviteDelivery';
import { apiClient } from '@/lib/api-client';
import { toast } from '@/hooks/use-toast';
import { roleLabel } from '@/lib/permissions';

interface InviteUserFlowProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after the invitation was created (the list of people may want to refresh). */
  onInvited?: () => void;
}

/** Invite dialog (POST /api/tenant/invite) that can be opened from anywhere, e.g. the sidebar Create menu. */
export const InviteUserFlow = ({ open, onOpenChange, onInvited }: InviteUserFlowProps) => {
  const [inviteLink, setInviteLink] = useState<{ link: string; notice: string; email: string } | null>(null);

  const invite = async ({ email, role }: UserFormValues) => {
    let delivery: InviteDelivery | undefined;
    try {
      const result = await apiClient.request<{ delivery?: InviteDelivery }>('/api/tenant/invite', {
        method: 'POST',
        body: JSON.stringify({ email, role }),
      });
      delivery = result?.delivery;
    } catch (error) {
      throw new Error(error instanceof Error && error.message ? error.message : "We couldn't send the invite. Try again.");
    }
    const link = deliveryLink(delivery);
    if (delivery && delivery.status !== 'sent') {
      // Email isn't set up (or failed): the admin gets the link to pass on by hand.
      if (link) setInviteLink({ link, notice: deliveryNotice(delivery), email });
      toast({
        title: 'Invitation created, but not emailed',
        description: link ? `Copy the link and send it to ${email} yourself.` : deliveryNotice(delivery),
        variant: link ? undefined : 'destructive',
      });
    } else {
      toast({ title: 'Invite sent', description: `${email} was invited as ${roleLabel(role)}.` });
    }
    onInvited?.();
  };

  return (
    <>
      <UserForm open={open} onOpenChange={onOpenChange} onSave={invite} />
      {inviteLink && (
        <InviteLinkDialog
          open
          onOpenChange={(next) => {
            if (!next) setInviteLink(null);
          }}
          title="Copy the invitation link"
          notice={inviteLink.notice}
          link={inviteLink.link}
          recipient={inviteLink.email}
        />
      )}
    </>
  );
};

export default InviteUserFlow;

import { useState, useEffect, useRef } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2 } from "lucide-react";
import { FormField } from "@/components/ui-patterns/FormField";
import { FormAlert } from "@/components/ui-patterns/FormAlert";
import { getErrorMessage } from "@/lib/form-errors";
import { LIMITS, email as emailFormatError, focusFirstInvalidSoon } from "@/lib/validation";

export interface UserFormValues {
  email: string;
  role: string;
}

export interface UserFormUser {
  id: string;
  name?: string;
  email?: string;
  role: string;
}

interface UserFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Should resolve on success and throw (or reject) with a readable message on failure. */
  onSave: (values: UserFormValues) => Promise<void>;
  /** When provided the form edits that member's role; otherwise it invites a new user. */
  user?: UserFormUser | null;
}

export const ASSIGNABLE_ROLES: { value: string; label: string; description: string }[] = [
  { value: "admin", label: "Admin", description: "Manage users, settings and all tickets" },
  { value: "agent", label: "Agent", description: "Work on and resolve tickets" },
  { value: "customer", label: "Customer", description: "Create and follow their own tickets" },
];

export const UserForm = ({ open, onOpenChange, onSave, user }: UserFormProps) => {
  const isEdit = !!user;
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("agent");
  const [errors, setErrors] = useState<{ email?: string; role?: string; form?: string }>({});
  const [isDirty, setIsDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  // Reset whenever the dialog opens or the edited user changes
  useEffect(() => {
    if (open) {
      setEmail(user?.email || "");
      setRole(user?.role === "viewer" ? "customer" : user?.role || "agent"); // stored value "viewer" is shown as Customer
      setErrors({});
      setIsDirty(false);
      setConfirmDiscard(false);
    }
  }, [open, user]);

  const validate = () => {
    const next: typeof errors = {};
    if (!isEdit) {
      if (!email.trim()) next.email = "Enter an email address.";
      else if (emailFormatError(email)) next.email = emailFormatError(email);
    }
    if (!role) next.role = "Choose a role.";
    setErrors(next);
    const ok = Object.keys(next).length === 0;
    if (!ok) focusFirstInvalidSoon(formRef.current);
    return ok;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validate()) return;
    setSaving(true);
    try {
      await onSave({ email: email.trim(), role });
      setIsDirty(false);
      onOpenChange(false);
    } catch (err) {
      setErrors({ form: getErrorMessage(err, "We could not send the invite. Try again.") });
    } finally {
      setSaving(false);
    }
  };

  const requestClose = () => {
    if (isDirty && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={(isOpen) => { if (!isOpen) requestClose(); }}>
      <DialogContent className="sm:max-w-[440px]">
        <form ref={formRef} onSubmit={handleSubmit} noValidate>
          <DialogHeader>
            <DialogTitle>{isEdit ? "Change role" : "Invite a user"}</DialogTitle>
            <DialogDescription>
              {isEdit
                ? `Choose what ${user?.name || user?.email || "this person"} can do.`
                : "We'll email them a link to join your organization. It works once and expires in 7 days."}
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4 py-4">
            {isEdit ? (
              <div className="space-y-1">
                <Label>Member</Label>
                <p className="text-sm text-muted-foreground">
                  {user?.name} {user?.email ? `(${user.email})` : ""}
                </p>
              </div>
            ) : (
              <FormField label="Email" id="invite-email" required error={errors.email}>
                {(f) => (
                  <Input
                    {...f}
                    type="email"
                    inputMode="email"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    maxLength={LIMITS.email}
                    value={email}
                    onChange={(e) => { setEmail(e.target.value); setIsDirty(true); setErrors((p) => ({ ...p, email: undefined, form: undefined })); }}
                  />
                )}
              </FormField>
            )}

            <div className="space-y-2">
              <Label htmlFor="user-role">Role</Label>
              <Select value={role} onValueChange={(v) => { setRole(v); setIsDirty(true); setErrors((p) => ({ ...p, role: undefined })); }}>
                <SelectTrigger id="user-role" aria-invalid={!!errors.role}>
                  <SelectValue placeholder="Select a role" />
                </SelectTrigger>
                <SelectContent>
                  {ASSIGNABLE_ROLES.map((r) => (
                    <SelectItem key={r.value} value={r.value}>
                      {r.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-sm text-muted-foreground">
                {ASSIGNABLE_ROLES.find((r) => r.value === role)?.description}
              </p>
              {errors.role && <p className="text-sm text-destructive">{errors.role}</p>}
            </div>

            <FormAlert message={errors.form} />
            {confirmDiscard && (
              <p role="alert" className="text-sm text-muted-foreground">
                You have unsaved changes. Select Discard to close without saving.
              </p>
            )}
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            {confirmDiscard ? (
              <>
                <Button type="button" variant="outline" onClick={() => setConfirmDiscard(false)}>Keep editing</Button>
                <Button type="button" variant="destructive" onClick={() => onOpenChange(false)}>Discard</Button>
              </>
            ) : (
              <>
                <Button type="button" variant="outline" onClick={requestClose} disabled={saving}>Cancel</Button>
                <Button type="submit" disabled={saving}>
                  {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                  {isEdit ? "Save role" : "Send invite"}
                </Button>
              </>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

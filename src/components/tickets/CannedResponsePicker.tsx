import React, { useState } from 'react';
import { Link } from 'react-router';
import { Loader2, MessageSquareText } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { useAuth } from '@/contexts/AuthContext';
import { isStaff } from '@/lib/permissions';
import { toast } from '@/components/common/appToast';
import { cannedResponsesApi, type CannedResponse } from '@/services/ticketFeaturesService';
import { getErrorMessage } from '@/lib/form-errors';

interface CannedResponsePickerProps {
  ticketId: string;
  /** Receives the rendered text ({{placeholders}} already filled in) to put into the reply box. */
  onInsert: (text: string) => void;
  disabled?: boolean;
}

/** "Canned responses" button for the reply box (agents and admins). Search, pick, and the rendered text is inserted. */
export const CannedResponsePicker: React.FC<CannedResponsePickerProps> = ({ ticketId, onInsert, disabled }) => {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [responses, setResponses] = useState<CannedResponse[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [insertingId, setInsertingId] = useState<string | null>(null);

  if (!isStaff(user?.role)) return null;

  const load = async () => {
    setError(null);
    try {
      setResponses(await cannedResponsesApi.list());
    } catch (e) {
      setError(getErrorMessage(e, "Canned responses couldn't be loaded."));
    }
  };

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) void load(); // always fresh: responses are edited in Settings
  };

  const handlePick = async (response: CannedResponse) => {
    setInsertingId(response.id);
    try {
      onInsert(await cannedResponsesApi.render(response.id, ticketId));
      setOpen(false);
    } catch (e) {
      toast.error("Couldn't insert the response", e instanceof Error ? e.message : undefined);
    } finally {
      setInsertingId(null);
    }
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" className="min-h-[44px]" disabled={disabled}>
          <MessageSquareText className="mr-2 h-4 w-4" aria-hidden={true} />
          Canned responses
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(92vw,24rem)] p-0">
        <Command
          filter={(value, search) => (value.toLowerCase().includes(search.toLowerCase()) ? 1 : 0)}
        >
          <CommandInput placeholder="Search responses" aria-label="Search canned responses" />
          <CommandList>
            {responses === null && !error && (
              <p role="status" className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden={true} /> Loading…
              </p>
            )}
            {error && (
              <div className="space-y-2 p-4">
                <p role="alert" className="text-sm text-destructive">{error}</p>
                <Button type="button" variant="outline" className="min-h-[44px]" onClick={load}>Try again</Button>
              </div>
            )}
            {responses && responses.length === 0 && (
              <p className="p-4 text-sm text-muted-foreground">
                No canned responses yet.{' '}
                <Link to="/settings/canned-responses" className="font-medium text-primary underline">Create one in Settings</Link>.
              </p>
            )}
            {responses && responses.length > 0 && (
              <>
                <CommandEmpty>No response matches your search.</CommandEmpty>
                <CommandGroup>
                  {responses.map((response) => (
                    <CommandItem
                      key={response.id}
                      value={`${response.title} ${response.body}`}
                      onSelect={() => handlePick(response)}
                      disabled={insertingId !== null}
                      className="min-h-[44px] items-start gap-2"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{response.title}</p>
                        <p className="line-clamp-2 text-xs text-muted-foreground">{response.body}</p>
                      </div>
                      {insertingId === response.id ? (
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden={true} />
                      ) : (
                        <Badge variant="outline" className="shrink-0 text-xs">{response.scope === 'shared' ? 'Shared' : 'Personal'}</Badge>
                      )}
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
};

export default CannedResponsePicker;

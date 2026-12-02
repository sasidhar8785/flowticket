import React from 'react';
import { Badge } from '@/components/ui/badge';
import { decodeSanitized, displayItems, formatTicketFieldValue, isEmptyFieldValue, NO_LONGER_IN_LIST, safeHttpUrl, type FieldValueDisplay, type TicketField } from '@/lib/customFieldValues';

interface Props {
  field: TicketField;
  value: unknown;
  /** The label people see for a stored value (dropdowns fed by a data source), and which values left the list. */
  display?: FieldValueDisplay;
}

/**
 * Read-only value of one custom field on the ticket page. Everything is rendered as text (React escapes it), links
 * only for http(s) addresses and e-mail addresses, long text wraps instead of widening the page.
 */
export const TicketCustomFieldValue: React.FC<Props> = ({ field, value, display }) => {
  // an unticked box has no stored value; it still reads as "No"
  if (field.field_type !== 'boolean' && isEmptyFieldValue(value)) {
    return <span className="text-muted-foreground">Not filled in</span>;
  }
  const text = formatTicketFieldValue(field, value);

  if (field.field_type === 'url') {
    const href = safeHttpUrl(String(value));
    return href ? (
      <a href={href} target="_blank" rel="noopener noreferrer" className="break-all text-primary underline-offset-4 hover:underline">
        {text}
      </a>
    ) : (
      <span className="break-all">{text}</span>
    );
  }
  if (field.field_type === 'email') {
    return (
      <a href={`mailto:${encodeURIComponent(decodeSanitized(String(value)).trim()).replace(/%40/g, '@')}`} className="break-all text-primary underline-offset-4 hover:underline">
        {text}
      </a>
    );
  }
  if (field.field_type === 'multiselect') {
    const items = displayItems(value, display);
    return (
      <span className="flex flex-wrap items-center gap-1.5">
        {items.map((item) => (
          <span key={item.value} className="inline-flex max-w-full flex-wrap items-center gap-1.5">
            <Badge variant="secondary" className="max-w-full whitespace-normal break-words font-normal">{item.text}</Badge>
            {item.missing && <span className="text-xs text-muted-foreground">{NO_LONGER_IN_LIST}</span>}
          </span>
        ))}
      </span>
    );
  }
  if (field.field_type === 'select') {
    // the label people know, never the stored value alone; a value that left the list stays visible with a gentle hint
    const [item] = displayItems(value, display);
    return (
      <span className="whitespace-pre-wrap break-words">
        {item ? item.text : text}
        {item?.missing && <span className="ml-2 text-xs text-muted-foreground">{NO_LONGER_IN_LIST}</span>}
      </span>
    );
  }
  return <span className="whitespace-pre-wrap break-words">{text}</span>;
};

export default TicketCustomFieldValue;

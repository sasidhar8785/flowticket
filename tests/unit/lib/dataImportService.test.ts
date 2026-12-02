import { describe, expect, it } from 'vitest';
import { autoMap, buildRecords, type EntityField } from '@/services/dataImportService';

const fields: EntityField[] = [
  { key: 'external_id', label: 'External ID', required: false, description: '', example: '', aliases: ['id', 'ticket id', 'ticket number'] },
  { key: 'title', label: 'Title', required: true, description: '', example: '', aliases: ['subject', 'summary'] },
  { key: 'requester_email', label: 'Requester email', required: false, description: '', example: '', aliases: ['requester', 'email'] },
  { key: 'assignee_email', label: 'Assignee email', required: false, description: '', example: '', aliases: ['assignee', 'agent'] },
];

describe('autoMap', () => {
  it('matches by label, key and alias, using each column once', () => {
    const m = autoMap(['Ticket ID', 'Subject', 'Requester Email', 'Agent', 'Unused'], fields);
    expect(m).toEqual({ external_id: 'Ticket ID', title: 'Subject', requester_email: 'Requester Email', assignee_email: 'Agent' });
  });
  it('leaves unmatched fields empty', () => {
    expect(autoMap(['Foo'], fields)).toEqual({ external_id: '', title: '', requester_email: '', assignee_email: '' });
  });
});

describe('buildRecords', () => {
  const rows = [{ A: 't1', B: 'x@y.co', C: 'rack-1', D: '' }];
  it('applies the mapping and optionally keeps unmapped columns', () => {
    const mapping = { title: 'A', requester_email: 'B' };
    expect(buildRecords(rows, ['A', 'B', 'C', 'D'], mapping, false)).toEqual([{ title: 't1', requester_email: 'x@y.co' }]);
    expect(buildRecords(rows, ['A', 'B', 'C', 'D'], mapping, true)).toEqual([{ title: 't1', requester_email: 'x@y.co', extra: { C: 'rack-1' } }]);
  });
});

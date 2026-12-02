import { describe, expect, it } from 'vitest';
import { zodResolver } from '@hookform/resolvers/zod';
import { apiOptionsSchema, baseTicketSchema, ticketEditSchema } from './ticket-form-schemas';

// The same call react-hook-form makes; these tests pin the messages people see after the zod 3 to zod 4 upgrade.
async function errorsOf(schema: Parameters<typeof zodResolver>[0], values: Record<string, unknown>) {
  const result = await zodResolver(schema)(values as never, undefined, { fields: {}, shouldUseNativeValidation: false } as never);
  return Object.fromEntries(Object.entries(result.errors).map(([key, error]) => [key, (error as { message?: string }).message]));
}

describe('baseTicketSchema (new ticket)', () => {
  it('keeps the required-field messages for empty text', async () => {
    expect(await errorsOf(baseTicketSchema, { title: '', description: '', category: '', priority: 'medium' })).toEqual({
      title: 'Title is required',
      description: 'Description is required',
      category: 'Category is required',
    });
  });

  it('keeps the length messages', async () => {
    const errors = await errorsOf(baseTicketSchema, { title: 'x'.repeat(201), description: 'y'.repeat(5001), category: 'IT', priority: 'low' });
    expect(errors).toEqual({ title: 'Title must be under 200 characters', description: 'Description must be under 5000 characters' });
  });

  it('says "Priority is required" only when the priority is missing', async () => {
    const base = { title: 'a', description: 'b', category: 'c' };
    expect((await errorsOf(baseTicketSchema, base)).priority).toBe('Priority is required');
    const wrong = (await errorsOf(baseTicketSchema, { ...base, priority: 'urgent' })).priority;
    expect(wrong).toBeTruthy();
    expect(wrong).not.toBe('Priority is required');
  });

  it('accepts a valid ticket and returns the parsed values', async () => {
    const result = await zodResolver(baseTicketSchema)({ title: 'Printer down', description: 'Second floor', category: 'IT', priority: 'high' } as never, undefined, { fields: {}, shouldUseNativeValidation: false } as never);
    expect(result.errors).toEqual({});
    expect(result.values).toEqual({ title: 'Printer down', description: 'Second floor', category: 'IT', priority: 'high' });
  });
});

describe('ticketEditSchema (edit ticket)', () => {
  const valid = { title: 'T', description: 'long enough description', category: 'IT', priority: 'medium', status: 'open' };

  it('defaults tags to an empty list', () => {
    expect(ticketEditSchema.parse(valid).tags).toEqual([]);
  });

  it('keeps the minimum description length message', async () => {
    expect((await errorsOf(ticketEditSchema, { ...valid, description: 'short' })).description).toBe('Description must be at least 10 characters');
  });

  it('keeps the title messages', async () => {
    expect((await errorsOf(ticketEditSchema, { ...valid, title: '' })).title).toBe('Title is required');
    expect((await errorsOf(ticketEditSchema, { ...valid, title: 'x'.repeat(256) })).title).toBe('Title must be under 255 characters');
  });

  it('accepts every status the server accepts and rejects others', () => {
    for (const status of ['open', 'in_progress', 'waiting', 'resolved', 'closed', 'cancelled']) {
      expect(ticketEditSchema.safeParse({ ...valid, status }).success).toBe(true);
    }
    expect(ticketEditSchema.safeParse({ ...valid, status: 'on_hold' }).success).toBe(false);
  });

  it('accepts an optional due date and assignee', () => {
    const parsed = ticketEditSchema.parse({ ...valid, dueDate: new Date('2026-12-31'), assignedTo: 'unassigned', tags: ['a'] });
    expect(parsed.tags).toEqual(['a']);
    expect(parsed.dueDate).toBeInstanceOf(Date);
  });
});

describe('apiOptionsSchema (custom field options from an API)', () => {
  it('accepts http and https URLs', () => {
    expect(apiOptionsSchema.safeParse({ url: 'https://api.example.com/options?x=1' }).success).toBe(true);
    expect(apiOptionsSchema.safeParse({ url: 'http://localhost:3000/options' }).success).toBe(true);
  });

  it('uses the custom message for anything that is not a URL', async () => {
    for (const url of ['', 'not a url', 'example.com/options']) {
      expect((await errorsOf(apiOptionsSchema, { url })).url).toBe('Please enter a valid URL');
    }
  });

  it('treats headers and pathToOptions as optional', () => {
    expect(apiOptionsSchema.parse({ url: 'https://a.test', headers: '', pathToOptions: '' })).toEqual({ url: 'https://a.test', headers: '', pathToOptions: '' });
  });
});

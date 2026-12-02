import React, { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { ListToolbar, FilterChips } from './ListToolbar';
import { ListPagination } from './ListPagination';
import { ListEmptyState } from './ListEmptyState';
import { useUrlListState } from '@/hooks/useUrlListState';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};
Element.prototype.hasPointerCapture ??= () => false;

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('ListToolbar', () => {
  it('debounces typing and commits once', () => {
    vi.useFakeTimers();
    const onQuery = vi.fn();
    render(<ListToolbar query="" onQueryChange={onQuery} searchLabel="Search users" />);
    const input = screen.getByLabelText('Search users');
    fireEvent.change(input, { target: { value: 'a' } });
    fireEvent.change(input, { target: { value: 'ab' } });
    fireEvent.change(input, { target: { value: 'abc' } });
    expect(onQuery).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(350); });
    expect(onQuery).toHaveBeenCalledTimes(1);
    expect(onQuery).toHaveBeenCalledWith('abc');
  });

  it('Enter commits immediately and Escape clears', () => {
    const onQuery = vi.fn();
    render(<ListToolbar query="" onQueryChange={onQuery} searchLabel="Search" />);
    const input = screen.getByLabelText('Search');
    fireEvent.change(input, { target: { value: 'vpn' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onQuery).toHaveBeenLastCalledWith('vpn');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onQuery).toHaveBeenLastCalledWith('');
    expect((input as HTMLInputElement).value).toBe('');
  });

  it('follows an external query change (Clear all)', () => {
    const { rerender } = render(<ListToolbar query="vpn" onQueryChange={() => {}} searchLabel="Search" />);
    expect((screen.getByLabelText('Search') as HTMLInputElement).value).toBe('vpn');
    rerender(<ListToolbar query="" onQueryChange={() => {}} searchLabel="Search" />);
    expect((screen.getByLabelText('Search') as HTMLInputElement).value).toBe('');
  });

  it('shows how many filters are active behind the phone Filters button', () => {
    render(
      <ListToolbar query="" onQueryChange={() => {}} searchLabel="Search" chips={[{ key: 'status', label: 'Status: Active', onRemove: () => {} }, { key: 'q', label: 'Search: x', onRemove: () => {} }]}>
        <span>filter controls</span>
      </ListToolbar>,
    );
    const button = screen.getByRole('button', { name: /Filters/ });
    expect(button.textContent).toContain('1');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
  });
});

describe('FilterChips', () => {
  it('removes one chip or all of them', async () => {
    const a = vi.fn(); const b = vi.fn(); const clear = vi.fn();
    render(<FilterChips chips={[{ key: 'a', label: 'Role: Agent', onRemove: a }, { key: 'b', label: 'Status: Active', onRemove: b }]} onClearAll={clear} />);
    await userEvent.click(screen.getByRole('button', { name: 'Remove filter Role: Agent' }));
    expect(a).toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(clear).toHaveBeenCalled();
  });

  it('renders nothing without chips', () => {
    const { container } = render(<FilterChips chips={[]} onClearAll={() => {}} />);
    expect(container.firstChild).toBeNull();
  });
});

describe('ListPagination', () => {
  it('shows the range and moves between pages', async () => {
    const onPage = vi.fn();
    render(<ListPagination page={2} size={25} total={312} onPageChange={onPage} onSizeChange={() => {}} noun="users" />);
    expect(screen.getByText('26–50 of 312 users')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /Next/ }));
    expect(onPage).toHaveBeenCalledWith(3);
    await userEvent.click(screen.getByRole('button', { name: /Previous/ }));
    expect(onPage).toHaveBeenCalledWith(1);
  });

  it('disables Previous on the first page and renders nothing when empty', () => {
    const { rerender, container } = render(<ListPagination page={1} size={10} total={30} onPageChange={() => {}} />);
    expect((screen.getByRole('button', { name: /Previous/ }) as HTMLButtonElement).disabled).toBe(true);
    rerender(<ListPagination page={1} size={10} total={0} onPageChange={() => {}} />);
    expect(container.firstChild).toBeNull();
  });
});

describe('ListEmptyState', () => {
  it('distinguishes "nothing yet" from "no results" and offers to clear filters', async () => {
    const clear = vi.fn();
    const { rerender } = render(<ListEmptyState filtered={false} title="No articles yet" hint="Write the first one." noun="articles" />);
    expect(screen.getByText('No articles yet')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
    rerender(<ListEmptyState filtered onClear={clear} title="No articles yet" noun="articles" />);
    expect(screen.getByText('No articles match your filters')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(clear).toHaveBeenCalled();
  });
});

describe('useUrlListState', () => {
  const options = { filters: { status: {} }, sorts: ['name'], defaultSort: 'name', defaultDir: 'asc' as const };
  function Probe() {
    const list = useUrlListState(options);
    const location = useLocation();
    const [n] = useState(0);
    return (
      <div>
        <span data-testid="search">{location.search}</span>
        <span data-testid="count">{list.activeCount + n}</span>
        <button onClick={() => list.setPage(3)}>page3</button>
        <button onClick={() => list.setFilter('status', 'active')}>filter</button>
        <button onClick={() => list.setSort('name')}>sort</button>
        <button onClick={list.clearFilters}>clear</button>
      </div>
    );
  }

  it('keeps filters in the URL, resets the page on a filter change and clears them', async () => {
    render(<MemoryRouter initialEntries={['/x?tab=items']}><Probe /></MemoryRouter>);
    await userEvent.click(screen.getByText('page3'));
    await waitFor(() => expect(screen.getByTestId('search').textContent).toBe('?tab=items&page=3'));
    await userEvent.click(screen.getByText('filter'));
    await waitFor(() => expect(screen.getByTestId('search').textContent).toBe('?tab=items&status=active'));
    await waitFor(() => expect(screen.getByTestId('count').textContent).toBe('1'));
    await userEvent.click(screen.getByText('sort'));
    await waitFor(() => expect(screen.getByTestId('search').textContent).toContain('dir=desc'));
    await userEvent.click(screen.getByText('clear'));
    await waitFor(() => expect(screen.getByTestId('search').textContent).toBe('?tab=items&dir=desc'));
    await waitFor(() => expect(screen.getByTestId('count').textContent).toBe('0'));
  });
});

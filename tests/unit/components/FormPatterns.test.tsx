import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { FormField } from '@/components/ui-patterns/FormField';
import { FormAlert } from '@/components/ui-patterns/FormAlert';
import { PasswordInput } from '@/components/ui-patterns/PasswordInput';
import { PasswordRequirements } from '@/components/ui-patterns/PasswordRequirements';

describe('FormField', () => {
  it('links label, hint and error to the control', () => {
    render(
      <FormField label="Email" required hint="Used to sign in" error="Enter a valid email address.">
        {(f) => <input {...f} />}
      </FormField>,
    );
    const input = screen.getByLabelText(/Email/);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-required')).toBe('true');
    const described = (input.getAttribute('aria-describedby') || '').split(' ');
    expect(described.map((id) => document.getElementById(id)?.textContent)).toEqual(['Enter a valid email address.', 'Used to sign in']);
  });

  it('keeps the asterisk out of the label text and sets nothing when the field is fine', () => {
    render(
      <FormField label="Name" required>
        <input />
      </FormField>,
    );
    const input = screen.getByLabelText(/Name/);
    expect(input.getAttribute('aria-invalid')).toBe('false');
    expect(input.hasAttribute('aria-describedby')).toBe(false);
    expect(screen.getByText('Name').textContent).toBe('Name');
  });

  it('shows the counter near the limit and flags it when over', () => {
    const { rerender } = render(
      <FormField label="Title" counter={{ value: 10, max: 100 }}>
        {(f) => <input {...f} />}
      </FormField>,
    );
    expect(screen.queryByText('10 / 100')).toBeNull();
    rerender(
      <FormField label="Title" counter={{ value: 90, max: 100 }}>
        {(f) => <input {...f} />}
      </FormField>,
    );
    expect(screen.getByText('90 / 100')).toBeTruthy();
    rerender(
      <FormField label="Title" counter={{ value: 120, max: 100 }}>
        {(f) => <input {...f} />}
      </FormField>,
    );
    expect(screen.getByLabelText('Title').getAttribute('aria-invalid')).toBe('true');
  });
});

describe('FormAlert', () => {
  it('renders nothing without a message', () => {
    const { container } = render(<FormAlert message="" />);
    expect(container.innerHTML).toBe('');
  });

  it('announces the error and offers a retry', () => {
    const retry = vi.fn();
    render(<FormAlert message="We could not reach the server." actionLabel="Try again" onAction={retry} />);
    expect(screen.getByRole('alert').textContent).toContain('We could not reach the server.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalled();
  });
});

describe('PasswordInput', () => {
  it('toggles visibility with an accessible button', () => {
    render(<PasswordInput aria-label="Password" />);
    const input = screen.getByLabelText('Password');
    expect(input.getAttribute('type')).toBe('password');
    expect(input.getAttribute('autocomplete')).toBe('current-password');
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(input.getAttribute('type')).toBe('text');
    expect(screen.getByRole('button', { name: 'Hide password' }).getAttribute('aria-pressed')).toBe('true');
  });
});

describe('PasswordRequirements', () => {
  it('reports which rules are met', () => {
    render(<PasswordRequirements password="abc" />);
    expect(screen.getAllByText(/not met yet/)).toHaveLength(3);
  });

  it('shows every rule as met for a strong password', () => {
    render(<PasswordRequirements password="Longenough123" />);
    expect(screen.getAllByText(/\(met\)/)).toHaveLength(3);
  });
});

describe('TextPromptDialog', () => {
  it('validates, keeps the dialog open on a bad value and submits a good one', async () => {
    const { TextPromptDialog } = await import('@/components/ui-patterns/TextPromptDialog');
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    render(
      <TextPromptDialog
        open
        title="Add a link"
        label="Link address"
        inputType="url"
        validate={(v) => (v.startsWith('https://') ? undefined : 'Start with https://')}
        onSubmit={onSubmit}
        onCancel={onCancel}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByText('Enter link address.')).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();

    const input = screen.getByLabelText(/Link address/);
    fireEvent.change(input, { target: { value: 'javascript:alert(1)' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByText('Start with https://')).toBeTruthy();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: ' https://example.com ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onSubmit).toHaveBeenCalledWith('https://example.com');
  });
});

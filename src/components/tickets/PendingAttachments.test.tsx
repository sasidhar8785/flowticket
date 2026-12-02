import React, { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('@/lib/api-client', () => ({
  apiClient: {
    request: vi.fn(async () => ({ maxFileBytes: 5 * 1024 * 1024, maxFiles: 2, maxRequestBytes: 10 * 1024 * 1024, extensions: ['png', 'pdf', 'txt'] })),
  },
}));

import { PendingAttachments } from './PendingAttachments';
import { resetUploadPolicyCache } from '@/hooks/useUploadPolicy';

afterEach(() => { cleanup(); resetUploadPolicyCache(); });

const Harness = () => {
  const [files, setFiles] = useState<File[]>([]);
  return <PendingAttachments files={files} onChange={setFiles} />;
};
const pick = (container: HTMLElement, files: File[]) => {
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files } });
};

describe('PendingAttachments', () => {
  it('shows the live limits and builds accept= from the allow-list', async () => {
    const { container } = render(<Harness />);
    await waitFor(() => expect(screen.getByText(/Up to 2 files, 5 MB each/)).toBeTruthy());
    expect(screen.getByText(/^Supported: images \(PNG\), PDF, text files \(TXT\)/)).toBeTruthy();
    expect((container.querySelector('input[type="file"]') as HTMLInputElement).accept).toBe('.png,.pdf,.txt');
  });

  it('explains every refused file, keeps the good ones, and lets the person dismiss and remove', async () => {
    const { container } = render(<Harness />);
    await waitFor(() => screen.getByText(/Up to 2 files/));
    pick(container, [
      new File(['x'], 'photo.png', { type: 'image/png' }),
      new File(['MZ'], 'invoice.pdf.exe', { type: 'application/pdf' }),
      new File([new Uint8Array(6 * 1024 * 1024)], 'huge.pdf', { type: 'application/pdf' }),
      new File([], 'empty.txt', { type: 'text/plain' }),
    ]);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('3 files weren\'t added');
    expect(alert.textContent).toContain('invoice.pdf.exe');
    expect(alert.textContent).toContain('The file is 6 MB. Files can be up to 5 MB.');
    expect(alert.textContent).toContain('The file is empty (0 bytes).');
    expect(screen.getByLabelText('Files to attach').textContent).toContain('photo.png');

    fireEvent.click(screen.getByRole('button', { name: /Dismiss/ }));
    expect(screen.queryByRole('alert')).toBeNull();

    const remove = screen.getByRole('button', { name: 'Remove photo.png' });
    expect(remove.className).toContain('h-11');
    fireEvent.click(remove);
    expect(screen.queryByLabelText('Files to attach')).toBeNull();
  });

  it('applies the count limit to the whole selection', async () => {
    const { container } = render(<Harness />);
    await waitFor(() => screen.getByText(/Up to 2 files/));
    pick(container, [new File(['1'], 'a.txt'), new File(['2'], 'b.txt')]);
    pick(container, [new File(['3'], 'c.txt')]);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Only 2 files can be attached at once.');
  });
});

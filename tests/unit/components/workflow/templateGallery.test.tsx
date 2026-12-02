import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const createWorkflow = vi.fn();
vi.mock('@/services/WorkflowService', () => ({
  workflowService: { createWorkflow: (...a: any[]) => createWorkflow(...a), getWorkflowTemplates: vi.fn().mockResolvedValue([]) },
  default: {}
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { TemplateGallery, workflowTemplates } from '@/components/workflow/WorkflowTemplates';
import { WORKFLOW_TEMPLATES } from '@/components/workflow/templates/catalog';

describe('TemplateGallery', () => {
  beforeEach(() => { createWorkflow.mockReset(); });

  it('lists every template and filters by search and category', () => {
    render(<TemplateGallery />);
    expect(screen.getAllByRole('button', { name: /^Use template / }).length).toBe(WORKFLOW_TEMPLATES.length);
    fireEvent.change(screen.getByLabelText('Search templates'), { target: { value: 'round robin' } });
    expect(screen.getAllByRole('button', { name: /^Use template / }).length).toBe(1);
    fireEvent.change(screen.getByLabelText('Search templates'), { target: { value: 'zzzz-nothing' } });
    expect(screen.getByText('No templates match')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    fireEvent.click(screen.getByRole('button', { name: 'SLA' }));
    expect(screen.getAllByRole('button', { name: /^Use template / }).length).toBe(WORKFLOW_TEMPLATES.filter((t) => t.category === 'SLA').length);
  });

  it('creates a paused draft with the real definition', async () => {
    createWorkflow.mockResolvedValue({ id: 'abc', name: 'Mine' });
    const onCreated = vi.fn();
    render(<TemplateGallery onCreated={onCreated} />);
    fireEvent.click(screen.getByRole('button', { name: 'Use template Round robin assignment' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Mine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create draft' }));
    await waitFor(() => expect(createWorkflow).toHaveBeenCalledTimes(1));
    const body = createWorkflow.mock.calls[0][0];
    expect(body).toMatchObject({ name: 'Mine', status: 'draft' });
    expect(body.definition.nodes.length).toBe(3);
    expect(body.definition.edges.length).toBe(2);
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
  });

  it('refuses an empty name and shows why', () => {
    render(<TemplateGallery />);
    fireEvent.click(screen.getByRole('button', { name: 'Use template Round robin assignment' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: '  ' } });
    expect(screen.getByRole('alert').textContent).toMatch(/name/i);
    expect((screen.getByRole('button', { name: 'Create draft' }) as HTMLButtonElement).disabled).toBe(true);
    expect(createWorkflow).not.toHaveBeenCalled();
  });

  it('hands templates to the legacy canvas in its own item format', () => {
    expect(workflowTemplates.length).toBe(WORKFLOW_TEMPLATES.length);
    const t = workflowTemplates.find((x) => x.id === 'round-robin-assignment')!;
    expect(t.nodes.map((n) => n.type)).toEqual(['TRIGGER', 'ACTION', 'ACTION']);
    expect(t.connections).toHaveLength(2);
  });
});

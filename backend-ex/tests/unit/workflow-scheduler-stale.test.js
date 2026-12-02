import { describe, it, expect, vi } from 'vitest';
import { createScheduler } from '../../microservices/workflow-service/workflowScheduler.js';

// failStaleRunning() fails executions that were "running" when the service died; those never pass through the
// execution service's emit(), so the scheduler reports them through onStaleFailed (workflow_executions_total{status="failed"}).
describe('workflow scheduler: stale executions are reported', () => {
  const quiet = { warn() {}, error() {}, info() {} };

  it('calls onStaleFailed with the number of executions that were failed', async () => {
    const db = { query: vi.fn().mockResolvedValue({ rowCount: 3, rows: [{}, {}, {}] }) };
    const onStaleFailed = vi.fn();
    const scheduler = createScheduler({ db, service: {}, log: quiet, onStaleFailed });
    expect(await scheduler.failStaleRunning()).toBe(3);
    expect(onStaleFailed).toHaveBeenCalledWith(3);
  });

  it('stays silent when nothing was stale, and a failing callback does not break the sweep', async () => {
    const none = createScheduler({ db: { query: vi.fn().mockResolvedValue({ rowCount: 0, rows: [] }) }, service: {}, log: quiet, onStaleFailed: vi.fn() });
    const cb = vi.fn();
    const quietNone = createScheduler({ db: { query: vi.fn().mockResolvedValue({ rowCount: 0, rows: [] }) }, service: {}, log: quiet, onStaleFailed: cb });
    await none.failStaleRunning();
    await quietNone.failStaleRunning();
    expect(cb).not.toHaveBeenCalled();

    const throwing = createScheduler({ db: { query: vi.fn().mockResolvedValue({ rowCount: 1, rows: [{}] }) }, service: {}, log: quiet, onStaleFailed: () => { throw new Error('boom'); } });
    expect(await throwing.failStaleRunning()).toBe(1);
  });
});

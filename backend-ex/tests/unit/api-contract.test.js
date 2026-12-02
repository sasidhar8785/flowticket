import { describe, it, expect } from 'vitest';
import { errorResponse, successResponse } from '../../microservices/shared/utils.js';

describe('shared response helpers', () => {
  it('errorResponse returns a body instead of throwing (callers do res.status(x).json(errorResponse(...)))', () => {
    const body = errorResponse('Ticket not found');
    expect(body).toMatchObject({ success: false, error: 'Ticket not found' });
    expect(body.timestamp).toBeTruthy();
  });

  it('errorResponse carries optional details', () => {
    expect(errorResponse('Validation failed', [{ field: 'name' }]).details).toEqual([{ field: 'name' }]);
    expect(errorResponse('x')).not.toHaveProperty('details');
  });

  it('successResponse keeps the {success, data} envelope the frontend client unwraps', () => {
    expect(successResponse({ id: 1 }, 'ok')).toMatchObject({ success: true, data: { id: 1 }, message: 'ok' });
  });
});

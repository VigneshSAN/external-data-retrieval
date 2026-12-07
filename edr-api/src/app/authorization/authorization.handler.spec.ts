import { describe, expect, it } from '@jest/globals';
import { handler } from './authorization.handler';

describe('authorization handler', () => {
  const validService = 'automotive-data-center';

  it.each([
    'get-vehicle-status',
    'get-service-history',
    'get-recall-data',
  ])('authorizes operation %s', async (operation) => {
    await expect(
      handler({ service: validService, operation }),
    ).resolves.toEqual({ outcome: 'AUTHORIZED' });
  });

  it.each([
    ['unsupported service', { service: 'unknown-service', operation: 'get-vehicle-status' }],
    ['unsupported operation', { service: validService, operation: 'unknown-operation' }],
  ])('denies %s', async (_description, input) => {
    await expect(handler(input)).resolves.toEqual({
      outcome: 'DENIED',
      error: {
        code: 403,
        message: 'Caller is not authorized for this service or operation',
      },
    });
  });

  it.each([
    ['missing service', { operation: 'get-vehicle-status' }],
    ['missing operation', { service: validService }],
  ])('safely denies %s', async (_description, input) => {
    await expect(handler(input)).resolves.toEqual({
      outcome: 'DENIED',
      error: { code: 403, message: 'Invalid authorization request' },
    });
  });

  it.each([
    ['null', null],
    ['array', []],
    ['string', 'authorization request'],
    ['number', 42],
    ['undefined', undefined],
    ['wrong field types', { service: 42, operation: false }],
  ])('safely denies malformed %s input', async (_description, input) => {
    await expect(handler(input)).resolves.toEqual({
      outcome: 'DENIED',
      error: { code: 403, message: 'Invalid authorization request' },
    });
  });
});

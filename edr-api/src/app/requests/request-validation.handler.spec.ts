import { describe, expect, it } from '@jest/globals';
import { handler } from './request-validation.handler';
import type { RequestValidationWorkflowInput } from './request-validation.handler';

describe('request validation handler', () => {
  const validRequest = {
    service: 'automotive-data-center',
    operation: 'get-vehicle-status',
    parameters: { vehicleId: 'vehicle-1' },
  };

  const invoke = (input: unknown) =>
    handler(input as RequestValidationWorkflowInput);

  it.each([
    'get-vehicle-status',
    'get-service-history',
    'get-recall-data',
  ])('accepts operation %s', async (operation) => {
    await expect(
      invoke({ ...validRequest, operation }),
    ).resolves.toEqual({ outcome: 'VALID' });
  });

  it.each([
    ['missing service', { operation: validRequest.operation, parameters: validRequest.parameters }],
    ['missing operation', { service: validRequest.service, parameters: validRequest.parameters }],
    ['missing parameters', { service: validRequest.service, operation: validRequest.operation }],
    ['missing vehicleId', { ...validRequest, parameters: {} }],
    ['unsupported service', { ...validRequest, service: 'unknown-service' }],
    ['unsupported operation', { ...validRequest, operation: 'unknown-operation' }],
    ['empty vehicleId', { ...validRequest, parameters: { vehicleId: '' } }],
    ['whitespace-only vehicleId', { ...validRequest, parameters: { vehicleId: '  \t' } }],
    ['non-string service', { ...validRequest, service: 42 }],
    ['non-string operation', { ...validRequest, operation: 42 }],
    ['non-object parameters', { ...validRequest, parameters: 'vehicle-1' }],
    ['non-string vehicleId', { ...validRequest, parameters: { vehicleId: 42 } }],
    ['unknown root property', { ...validRequest, unexpected: true }],
    ['unknown nested property', { ...validRequest, parameters: { vehicleId: 'vehicle-1', unexpected: true } }],
  ])('returns INVALID for %s', async (_description, request) => {
    const result = await invoke(request);

    expect(result.outcome).toBe('INVALID');
    if (result.outcome === 'INVALID') {
      expect(result.errors.length).toBeGreaterThan(0);
      expect(
        result.errors.every(
          (error) =>
            typeof error.field === 'string' &&
            typeof error.message === 'string',
        ),
      ).toBe(true);
    }
  });

  it('accepts workflow retry metadata without validating it as a request property', async () => {
    await expect(
      invoke({
        ...validRequest,
        retry: { attempt: 1, maxAttempts: 3 },
      }),
    ).resolves.toEqual({ outcome: 'VALID' });
  });

  it.each([
    ['null', null],
    ['array', []],
    ['string', 'request'],
    ['number', 42],
    ['undefined', undefined],
  ])('returns a structured INVALID response for %s input', async (_description, input) => {
    await expect(invoke(input)).resolves.toEqual({
      outcome: 'INVALID',
      errors: [
        { field: 'request', message: 'Input must be an object' },
      ],
    });
  });
});

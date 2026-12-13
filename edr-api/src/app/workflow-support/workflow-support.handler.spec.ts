import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { DynamoDBStorageService } from '../requests/dynamodb-storage.service';
import { handler } from './workflow-support.handler';

describe('workflow support handler', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('marks a request as running when the workflow starts', async () => {
    const markRunning = jest.spyOn(DynamoDBStorageService.prototype, 'markRunning')
      .mockResolvedValue(undefined);
    await expect(handler({ action: 'MARK_RUNNING', requestId: 'request-1' }))
      .resolves.toEqual({ requestId: 'request-1', status: 'RUNNING' });
    expect(markRunning).toHaveBeenCalledWith('request-1');
  });

  it('records each provider attempt and rejects invalid counters', async () => {
    const updateAttempts = jest.spyOn(DynamoDBStorageService.prototype, 'updateAttempts')
      .mockResolvedValue(undefined);
    await expect(handler({ action: 'UPDATE_ATTEMPTS', requestId: 'request-1', attempts: 2 }))
      .resolves.toEqual({ requestId: 'request-1', attempts: 2 });
    expect(updateAttempts).toHaveBeenCalledWith('request-1', 2);
    await expect(handler({ action: 'UPDATE_ATTEMPTS', requestId: 'request-1', attempts: 0 }))
      .rejects.toThrow('attempts must be a positive integer');
  });

  it('records malformed authorization responses as failures', async () => {
    const markFailed = jest.spyOn(DynamoDBStorageService.prototype, 'markFailed')
      .mockResolvedValue(undefined);
    await handler({
      action: 'MARK_FAILED',
      workflowInput: {
        requestId: 'request-1',
        validationResponse: { Payload: { outcome: 'VALID' } },
        authorizationResponse: { Payload: null },
      },
    });
    expect(markFailed).toHaveBeenCalledWith(
      'request-1',
      { code: 500, message: 'Invalid authorizationResponse payload' },
      expect.any(String),
    );
  });

  it('preserves provider failure details from the workflow input', async () => {
    const markFailed = jest.spyOn(DynamoDBStorageService.prototype, 'markFailed')
      .mockResolvedValue(undefined);
    await handler({
      action: 'MARK_FAILED',
      workflowInput: {
        requestId: 'request-1',
        providerResponse: {
          Payload: { outcome: 'FAILED', error: { code: 403, message: 'Provider denied access' } },
        },
      },
    });
    expect(markFailed).toHaveBeenCalledWith(
      'request-1',
      { code: 403, message: 'Provider denied access' },
      expect.any(String),
    );
  });

  it('normalizes provider data into the workflow result shape', async () => {
    const data = { vehicleId: 'vehicle-1', vehicleStatus: 'ACTIVE' };

    const result = await handler({
      action: 'NORMALIZE',
      providerResponse: { Payload: { outcome: 'SUCCEEDED', data } },
    });

    expect(result).toMatchObject({
      data,
      source: 'automotive-data-center',
    });
    if ('retrievedAt' in result) {
      expect(new Date(result.retrievedAt).toISOString()).toBe(
        result.retrievedAt,
      );
    } else {
      throw new Error('Expected a normalized result');
    }
  });

  it('stores the normalized result for the request', async () => {
    const normalizedResult = {
      data: { vehicleId: 'vehicle-1' },
      retrievedAt: '2026-01-01T00:00:00.000Z',
      source: 'automotive-data-center',
    };
    const storeResult = jest
      .spyOn(DynamoDBStorageService.prototype, 'storeResult')
      .mockResolvedValue(undefined);

    await expect(
      handler({
        action: 'STORE_RESULT',
        requestId: 'request-1',
        normalizedResult: { Payload: normalizedResult },
      }),
    ).resolves.toEqual({ requestId: 'request-1', outcome: 'STORED' });
    expect(storeResult).toHaveBeenCalledWith('request-1', normalizedResult);
  });

  it('marks a request as successful', async () => {
    const markSuccess = jest
      .spyOn(DynamoDBStorageService.prototype, 'markSuccess')
      .mockResolvedValue(undefined);

    await expect(
      handler({ action: 'MARK_SUCCESS', requestId: 'request-1' }),
    ).resolves.toEqual({ requestId: 'request-1', status: 'SUCCEEDED' });
    expect(markSuccess).toHaveBeenCalledWith(
      'request-1',
      expect.any(String),
    );
  });

  it('marks a request as failed with workflow error details', async () => {
    const markFailed = jest
      .spyOn(DynamoDBStorageService.prototype, 'markFailed')
      .mockResolvedValue(undefined);

    await expect(
      handler({
        action: 'MARK_FAILED',
        requestId: 'request-1',
        workflowError: {
          code: 'PROVIDER_RETRIES_EXHAUSTED',
          message: 'Provider retry limit reached.',
          statusCode: 503,
        },
      }),
    ).resolves.toEqual({ requestId: 'request-1', status: 'FAILED' });
    expect(markFailed).toHaveBeenCalledWith(
      'request-1',
      { code: 503, message: 'Provider retry limit reached.' },
      expect.any(String),
    );
  });

  it('preserves validation details when marking a request failed', async () => {
    const markFailed = jest
      .spyOn(DynamoDBStorageService.prototype, 'markFailed')
      .mockResolvedValue(undefined);

    await handler({
      action: 'MARK_FAILED',
      requestId: 'request-1',
      validationResponse: {
        Payload: {
          outcome: 'INVALID',
          errors: [{ field: 'parameters.vehicleId', message: 'is required' }],
        },
      },
    });

    expect(markFailed).toHaveBeenCalledWith(
      'request-1',
      { code: 400, message: 'parameters.vehicleId: is required' },
      expect.any(String),
    );
  });
});

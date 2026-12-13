import { jest } from '@jest/globals';
import { handler } from './automotive-provider.handler';
import {
  AutomotiveProviderService,
  ProviderError,
} from './automotive-provider.service';
import type { ProviderLambdaInput } from './provider-lambda.interface';

describe('automotive provider handler', () => {
  const input: ProviderLambdaInput = {
    operation: 'get-vehicle-status',
    vehicleId: 'vehicle-1',
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    'get-vehicle-status',
    'get-service-history',
    'get-recall-data',
  ])('returns provider data for %s', async (operation) => {
    const data = { vehicleId: input.vehicleId, result: 'provider data' };
    const retrieveData = jest
      .spyOn(AutomotiveProviderService.prototype, 'retrieveData')
      .mockResolvedValue(data);

    await expect(handler({ ...input, operation })).resolves.toEqual({
      outcome: 'SUCCEEDED',
      data,
    });
    expect(retrieveData).toHaveBeenCalledWith(
      operation,
      input.vehicleId,
      expect.any(AbortSignal),
    );
  });

  const invalidInputs: [string, unknown][] = [
    ['null', null],
    ['array', []],
    ['missing operation', { vehicleId: input.vehicleId }],
    ['blank operation', { ...input, operation: '  ' }],
    ['unsupported operation', { ...input, operation: 'unsupported' }],
    ['missing vehicleId', { operation: input.operation }],
    ['blank vehicleId', { ...input, vehicleId: '  ' }],
  ];

  it.each(invalidInputs)('rejects %s input', async (_description, event) => {
    const malformedEvent: unknown = event;
    const retrieveData = jest.spyOn(
      AutomotiveProviderService.prototype,
      'retrieveData',
    );

    await expect(handler(malformedEvent as ProviderLambdaInput)).resolves.toEqual({
      outcome: 'FAILED',
      statusCode: 400,
      error: { code: 400, message: expect.any(String) },
    });
    expect(retrieveData).not.toHaveBeenCalled();
  });

  it.each([400, 403])('returns FAILED for provider error %i', async (statusCode) => {
    jest
      .spyOn(AutomotiveProviderService.prototype, 'retrieveData')
      .mockRejectedValue(new ProviderError('provider failure', statusCode));

    await expect(handler(input)).resolves.toEqual({
      outcome: 'FAILED',
      statusCode,
      error: { code: statusCode, message: 'provider failure' },
    });
  });

  it('preserves the retry delay for a 429 error', async () => {
    jest
      .spyOn(AutomotiveProviderService.prototype, 'retrieveData')
      .mockRejectedValue(new ProviderError('rate limited', 429, 5));

    await expect(handler(input)).resolves.toEqual({
      outcome: 'RETRYABLE',
      statusCode: 429,
      retryAfterSeconds: 5,
      error: { code: 429, message: 'rate limited' },
    });
  });

  it('returns RETRYABLE without a retry delay for a 500 error', async () => {
    jest
      .spyOn(AutomotiveProviderService.prototype, 'retrieveData')
      .mockRejectedValue(new ProviderError('provider unavailable', 500));

    await expect(handler(input)).resolves.toEqual({
      outcome: 'RETRYABLE',
      statusCode: 500,
      error: { code: 500, message: 'provider unavailable' },
    });
  });

  it('aborts after three seconds and returns a retryable timeout', async () => {
    jest.useFakeTimers();

    try {
      let signal: AbortSignal | undefined;
      jest
        .spyOn(AutomotiveProviderService.prototype, 'retrieveData')
        .mockImplementation((_operation, _vehicleId, providerSignal) => {
          signal = providerSignal;
          if (!providerSignal) {
            throw new Error('Expected an abort signal');
          }
          return new Promise((_resolve, reject) => {
            providerSignal.addEventListener(
              'abort',
              () => reject(new ProviderError('aborted', 400)),
              { once: true },
            );
          });
        });

      const result = handler(input);
      expect(signal).toBeDefined();
      await jest.advanceTimersByTimeAsync(2999);
      expect(signal?.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      expect(signal?.aborted).toBe(true);
      await expect(result).resolves.toEqual({
        outcome: 'RETRYABLE',
        statusCode: 504,
        error: { code: 504, message: 'Provider request timed out' },
      });
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('rethrows unexpected errors', async () => {
    const error = new Error('unexpected error');
    jest
      .spyOn(AutomotiveProviderService.prototype, 'retrieveData')
      .mockRejectedValue(error);

    await expect(handler(input)).rejects.toBe(error);
  });

  it('rethrows unsupported provider errors', async () => {
    const error = new ProviderError('unsupported status', 401);
    jest
      .spyOn(AutomotiveProviderService.prototype, 'retrieveData')
      .mockRejectedValue(error);

    await expect(handler(input)).rejects.toBe(error);
  });

  it.each(['success', 'failure'])('clears the timer after %s', async (outcome) => {
    jest.useFakeTimers();

    try {
      const retrieveData = jest.spyOn(
        AutomotiveProviderService.prototype,
        'retrieveData',
      );
      if (outcome === 'success') {
        retrieveData.mockResolvedValue({ vehicleId: input.vehicleId });
      } else {
        retrieveData.mockRejectedValue(new ProviderError('failure', 400));
      }
      const setTimeoutSpy = jest.spyOn(globalThis, 'setTimeout');
      const clearTimeoutSpy = jest.spyOn(globalThis, 'clearTimeout');

      await handler(input);

      expect(setTimeoutSpy).toHaveBeenCalledTimes(1);
      expect(clearTimeoutSpy).toHaveBeenCalledWith(setTimeoutSpy.mock.results[0].value);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.restoreAllMocks();
      jest.useRealTimers();
    }
  });
});

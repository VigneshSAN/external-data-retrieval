import { AutomotiveProviderService, ProviderError } from './automotive-provider.service';
import type { ProviderLambdaInput, ProviderLambdaResponse } from './provider-lambda.interface';

const provider = new AutomotiveProviderService();
const supportedOperations = [
  'get-vehicle-status',
  'get-service-history',
  'get-recall-data',
];

export async function handler(
  input: ProviderLambdaInput,
): Promise<ProviderLambdaResponse> {
  let validationMessage: string | undefined;

  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    validationMessage = 'Input must be an object';
  } else if (typeof input.operation !== 'string' || !input.operation.trim()) {
    validationMessage = 'operation must be a non-empty string';
  } else if (!supportedOperations.includes(input.operation)) {
    validationMessage = 'operation is not supported';
  } else if (typeof input.vehicleId !== 'string' || !input.vehicleId.trim()) {
    validationMessage = 'vehicleId must be a non-empty string';
  }

  if (validationMessage) {
    return {
      outcome: 'FAILED',
      statusCode: 400,
      error: { code: 400, message: validationMessage },
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);

  try {
    const data = await provider.retrieveData(input.operation, input.vehicleId, controller.signal);
    return { outcome: 'SUCCEEDED', data };
  } catch (error) {
    if (!(error instanceof ProviderError)) {
      throw error;
    }

    if (controller.signal.aborted) {
      return {
        outcome: 'RETRYABLE',
        statusCode: 504,
        error: { code: 504, message: 'Provider request timed out' },
      };
    }

    const details = {
      statusCode: error.statusCode,
      error: { code: error.statusCode, message: error.message },
    };

    if (error.statusCode === 429 || error.statusCode >= 500) {
      return {
        outcome: 'RETRYABLE',
        ...details,
        ...(error.retryAfterSeconds !== undefined && {
          retryAfterSeconds: error.retryAfterSeconds,
        }),
      };
    }

    if (error.statusCode === 400 || error.statusCode === 403) {
      return { outcome: 'FAILED', ...details };
    }

    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

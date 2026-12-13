
import { DynamoDBStorageService } from '../requests/dynamodb-storage.service';
import type { RetrievalRequest } from '../requests/interface/retrieval-request.interface';

export interface WorkflowSupportInput {
  action?: unknown;
  [key: string]: unknown;
}

export interface NormalizedResult extends Record<string, unknown> {
  data: Record<string, unknown>;
  retrievedAt: string;
  source: 'automotive-data-center';
}

export type WorkflowSupportResponse =
  | NormalizedResult
  | { requestId: string; outcome: 'STORED' }
  | { requestId: string; status: 'RUNNING' }
  | { requestId: string; attempts: number }
  | { requestId: string; status: 'SUCCEEDED' }
  | { requestId: string; status: 'FAILED' };

const storage = new DynamoDBStorageService();

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value)
  );
}

function requiredRequestId(input: Record<string, unknown>): string {
  if (
    typeof input.requestId !== 'string' ||
    !input.requestId.trim()
  ) {
    throw new Error('requestId is required');
  }

  return input.requestId;
}

function getNormalizedResult(
  input: Record<string, unknown>,
): NormalizedResult {
  const resultEnvelope = input.normalizedResult;

  if (
    !isRecord(resultEnvelope) ||
    !isRecord(resultEnvelope.Payload)
  ) {
    throw new Error('normalizedResult.Payload must be an object');
  }

  const result = resultEnvelope.Payload;

  if (
    !isRecord(result.data) ||
    typeof result.retrievedAt !== 'string' ||
    result.source !== 'automotive-data-center'
  ) {
    throw new Error('normalized result has an invalid shape');
  }

  return {
    data: result.data,
    retrievedAt: result.retrievedAt,
    source: 'automotive-data-center',
  };
}

function getErrorDetails(
  input: Record<string, unknown>,
): NonNullable<RetrievalRequest['error']> {
  const workflowError = input.workflowError;

  if (isRecord(workflowError)) {
    const code =
      typeof workflowError.statusCode === 'number'
        ? workflowError.statusCode
        : typeof workflowError.code === 'number'
          ? workflowError.code
          : 500;

    const message =
      typeof workflowError.message === 'string'
        ? workflowError.message
        : typeof workflowError.code === 'string'
          ? workflowError.code
          : 'Request processing failed';

    return { code, message };
  }

  for (const responseName of [
    'providerResponse',
    'authorizationResponse',
    'validationResponse',
  ]) {
    const response = input[responseName];
    const payload = isRecord(response)
      ? response.Payload
      : undefined;

    if (!isRecord(payload)) {
      continue;
    }

    if (isRecord(payload.error)) {
      return {
        code:
          typeof payload.error.code === 'number'
            ? payload.error.code
            : 500,
        message:
          typeof payload.error.message === 'string'
            ? payload.error.message
            : 'Request processing failed',
      };
    }

    if (Array.isArray(payload.errors)) {
      const message = payload.errors
        .filter(isRecord)
        .map((error) => {
          const field =
            typeof error.field === 'string'
              ? error.field
              : 'request';

          const detail =
            typeof error.message === 'string'
              ? error.message
              : 'is invalid';

          return `${field}: ${detail}`;
        })
        .join('; ');

      return {
        code: 400,
        message: message || 'Request validation failed',
      };
    }
  }

  for (const errorName of [
    'markRunningTaskError',
    'updateAttemptsTaskError',
    'validationTaskError',
    'authorizationTaskError',
    'providerTaskError',
    'normalizationTaskError',
    'storageTaskError',
    'markSuccessTaskError',
    'failureHandlerError',
  ]) {
    const taskError = input[errorName];

    if (isRecord(taskError)) {
      const message =
        typeof taskError.Cause === 'string'
          ? taskError.Cause
          : typeof taskError.Error === 'string'
            ? taskError.Error
            : 'Request processing failed';

      return { code: 500, message };
    }
  }

  for (const responseName of [
    'providerResponse',
    'authorizationResponse',
    'validationResponse',
  ]) {
    if (responseName in input) {
      const response = input[responseName];
      if (!isRecord(response) || !isRecord(response.Payload) ||
          typeof response.Payload.outcome !== 'string') {
        return { code: 500, message: `Invalid ${responseName} payload` };
      }
    }
  }

  return {
    code: 500,
    message: 'Request processing failed',
  };
}

export async function handler(
  input: unknown,
): Promise<WorkflowSupportResponse> {
  if (!isRecord(input)) {
    throw new Error('Workflow support input must be an object');
  }

  switch (input.action) {
    case 'MARK_RUNNING': {
      const requestId = requiredRequestId(input);
      await storage.markRunning(requestId);
      return { requestId, status: 'RUNNING' };
    }

    case 'UPDATE_ATTEMPTS': {
      const requestId = requiredRequestId(input);
      const attempts = input.attempts;
      if (typeof attempts !== 'number' || !Number.isSafeInteger(attempts) || attempts < 1) {
        throw new Error('attempts must be a positive integer');
      }
      await storage.updateAttempts(requestId, attempts);
      return { requestId, attempts };
    }

    case 'NORMALIZE': {
      const providerResponse = input.providerResponse;

      const providerPayload = isRecord(providerResponse)
        ? providerResponse.Payload
        : undefined;

      if (
        !isRecord(providerPayload) ||
        !isRecord(providerPayload.data)
      ) {
        throw new Error(
          'providerResponse.Payload.data must be an object',
        );
      }

      return {
        data: providerPayload.data,
        retrievedAt: new Date().toISOString(),
        source: 'automotive-data-center',
      };
    }

    case 'STORE_RESULT': {
      const requestId = requiredRequestId(input);
      const result = getNormalizedResult(input);

      await storage.storeResult(requestId, result);

      return { requestId, outcome: 'STORED' };
    }

    case 'MARK_SUCCESS': {
      const requestId = requiredRequestId(input);

      await storage.markSuccess(
        requestId,
        new Date().toISOString(),
      );

      return { requestId, status: 'SUCCEEDED' };
    }

    case 'MARK_FAILED': {
      const workflowInput = isRecord(input.workflowInput)
        ? input.workflowInput
        : input;

      const requestId = requiredRequestId(workflowInput);
      const error = getErrorDetails(workflowInput);

      await storage.markFailed(
        requestId,
        error,
        new Date().toISOString(),
      );

      return { requestId, status: 'FAILED' };
    }

    default:
      throw new Error('Unsupported workflow support action');
  }
}

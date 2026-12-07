import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';
import { CreateRequestDto } from './dto/create-request.dto';

export interface RequestValidationWorkflowInput {
  service?: unknown;
  operation?: unknown;
  parameters?: unknown;
  retry?: {
    attempt: number;
    maxAttempts: number;
    delaySeconds?: number;
  };
}

export interface RequestValidationSuccessResponse {
  outcome: 'VALID';
}

export interface RequestValidationFailureResponse {
  outcome: 'INVALID';
  errors: Array<{
    field: string;
    message: string;
  }>;
}

export type RequestValidationResponse =
  | RequestValidationSuccessResponse
  | RequestValidationFailureResponse;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function flattenValidationErrors(
  validationErrors: ValidationError[],
  parentField = '',
): Array<{ field: string; message: string }> {
  return validationErrors.flatMap((validationError) => {
    const field = parentField
      ? `${parentField}.${validationError.property}`
      : validationError.property;
    const currentErrors = Object.values(validationError.constraints ?? {}).map(
      (message) => ({ field, message }),
    );

    return [
      ...currentErrors,
      ...flattenValidationErrors(validationError.children ?? [], field),
    ];
  });
}

export async function handler(
  input: RequestValidationWorkflowInput,
): Promise<RequestValidationResponse> {
  if (!isRecord(input)) {
    return {
      outcome: 'INVALID',
      errors: [{ field: 'request', message: 'Input must be an object' }],
    };
  }

  const requestPayload = Object.fromEntries(
    Object.entries(input).filter(([field]) => field !== 'retry'),
  );
  const requestDto = plainToInstance(CreateRequestDto, requestPayload);
  const validationErrors = await validate(requestDto, {
    whitelist: true,
    forbidNonWhitelisted: true,
    forbidUnknownValues: true,
  });
  const errors = flattenValidationErrors(validationErrors);
  const parameters = requestPayload.parameters;

  // The API DTO permits whitespace-only IDs; this Lambda intentionally rejects them.
  if (
    isRecord(parameters) &&
    typeof parameters.vehicleId === 'string' &&
    parameters.vehicleId.trim().length === 0
  ) {
    errors.push({
      field: 'parameters.vehicleId',
      message: 'vehicleId must not contain only whitespace',
    });
  }

  if (errors.length > 0) {
    return { outcome: 'INVALID', errors };
  }

  return { outcome: 'VALID' };
}

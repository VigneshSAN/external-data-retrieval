export interface ProviderLambdaInput {
  operation: string;
  vehicleId: string;
}

export interface ProviderLambdaSuccessResponse {
  outcome: 'SUCCEEDED';
  data: Record<string, unknown>;
}

export interface ProviderLambdaRetryableResponse {
  outcome: 'RETRYABLE';
  statusCode: number;
  retryAfterSeconds?: number;
  error: {
    code: number;
    message: string;
  };
}

export interface ProviderLambdaFailedResponse {
  outcome: 'FAILED';
  statusCode: number;
  error: {
    code: number;
    message: string;
  };
}

export type ProviderLambdaResponse =
  | ProviderLambdaSuccessResponse
  | ProviderLambdaRetryableResponse
  | ProviderLambdaFailedResponse;

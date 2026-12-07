export interface AuthorizationWorkflowInput {
  service?: unknown;
  operation?: unknown;
}

export interface AuthorizationSuccessResponse {
  outcome: 'AUTHORIZED';
}

export interface AuthorizationDeniedResponse {
  outcome: 'DENIED';
  error: {
    code: 403;
    message: string;
  };
}

export type AuthorizationResponse =
  | AuthorizationSuccessResponse
  | AuthorizationDeniedResponse;

const supportedOperations = [
  'get-vehicle-status',
  'get-service-history',
  'get-recall-data',
];

function isAuthorizationWorkflowInput(
  input: unknown,
): input is AuthorizationWorkflowInput {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}

export async function handler(input: unknown): Promise<AuthorizationResponse> {
  if (!isAuthorizationWorkflowInput(input)) {
    return {
      outcome: 'DENIED',
      error: { code: 403, message: 'Invalid authorization request' },
    };
  }

  if (typeof input.service !== 'string' || typeof input.operation !== 'string') {
    return {
      outcome: 'DENIED',
      error: { code: 403, message: 'Invalid authorization request' },
    };
  }

  if (
    input.service !== 'automotive-data-center' ||
    !supportedOperations.includes(input.operation)
  ) {
    return {
      outcome: 'DENIED',
      error: {
        code: 403,
        message: 'Caller is not authorized for this service or operation',
      },
    };
  }

  return { outcome: 'AUTHORIZED' };
}

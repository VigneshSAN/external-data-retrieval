import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('retrieval workflow definition', () => {
  const definition = JSON.parse(readFileSync(
    join(__dirname, '../../../infrastructure/step-functions/retrieval-workflow.asl.json'),
    'utf8',
  )) as {
    States: Record<string, {
      Next?: string;
      Default?: string;
      Result?: { attempt: number; maxAttempts: number };
      Parameters?: { Payload?: Record<string, string> };
    }>;
  };
  const states = definition.States;

  it('marks requests running and records every provider attempt, including retries', () => {
    expect(states.InitializeRetryCounter.Result).toEqual({ attempt: 1, maxAttempts: 3 });
    expect(states.InitializeRetryCounter.Next).toBe('MarkRunning');
    expect(states.MarkRunning.Parameters?.Payload).toMatchObject({
      action: 'MARK_RUNNING', 'requestId.$': '$.requestId',
    });
    expect(states.MarkRunning.Next).toBe('ValidateRequest');
    expect(states.UpdateAttempts.Parameters?.Payload).toMatchObject({
      action: 'UPDATE_ATTEMPTS', 'requestId.$': '$.requestId', 'attempts.$': '$.retry.attempt',
    });
    expect(states.UpdateAttempts.Next).toBe('InvokeProvider');
    expect(states.WaitBeforeRetry.Next).toBe('UpdateAttempts');
    expect(states.CheckRetryLimit.Default).toBe('CheckExhaustedErrorType');
    expect(states.EvaluateProviderResponse.Default).toBe('MarkFailed');
  });
});

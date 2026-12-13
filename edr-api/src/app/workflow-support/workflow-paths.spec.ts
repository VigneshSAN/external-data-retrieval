import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

interface State {
  Type: string;
  Next?: string;
  End?: boolean;
  Default?: string;
  Result?: Json;
  ResultPath?: string | null;
  Parameters?: Json;
  Choices?: Json[];
  SecondsPath?: string;
  Error?: string;
  Catch?: { ErrorEquals: string[]; ResultPath: string; Next: string }[];
}

const definition = JSON.parse(readFileSync(
  join(__dirname, '../../../infrastructure/step-functions/retrieval-workflow.asl.json'),
  'utf8',
)) as { StartAt: string; States: Record<string, State> };

const lookup = (path: string, data: Json): Json =>
  path.replace(/^\$\.?/, '').split('.').filter(Boolean).reduce((v, k) => v?.[k], data);

const assign = (data: Json, path: string | null | undefined, value: Json): Json => {
  if (path === null) return data;
  if (!path || path === '$') return value;
  const keys = path.replace(/^\$\./, '').split('.');
  const out = { ...data };
  let cursor = out;
  keys.slice(0, -1).forEach((k) => (cursor = cursor[k] = { ...cursor[k] }));
  cursor[keys[keys.length - 1]] = value;
  return out;
};

const resolveParams = (params: Json, data: Json): Json => {
  if (Array.isArray(params) || params === null || typeof params !== 'object') return params;
  return Object.fromEntries(Object.entries(params).map(([key, value]) => {
    if (!key.endsWith('.$')) return [key, resolveParams(value, data)];
    const expr = value as string;
    const math = /^States\.MathAdd\((\$[\w.]+),\s*(\d+)\)$/.exec(expr);
    return [key.slice(0, -2), math ? lookup(math[1], data) + Number(math[2]) : lookup(expr, data)];
  }));
};

const matches = (rule: Json, data: Json): boolean => {
  if (rule.And) return rule.And.every((r: Json) => matches(r, data));
  const value = lookup(rule.Variable, data);
  if ('IsPresent' in rule) return (value !== undefined) === rule.IsPresent;
  if ('IsNumeric' in rule) return (typeof value === 'number') === rule.IsNumeric;
  if ('StringEquals' in rule) return value === rule.StringEquals;
  if ('NumericEquals' in rule) return value === rule.NumericEquals;
  if ('NumericGreaterThan' in rule) return value > rule.NumericGreaterThan;
  if ('NumericLessThanPath' in rule) return value < lookup(rule.NumericLessThanPath, data);
  throw new Error(`Unsupported choice rule ${JSON.stringify(rule)}`);
};

interface Scenario {
  validate?: Json;
  authorize?: Json;
  provider: (Json | { throws: string })[];
  failSupportAction?: string;
}

const run = (scenario: Scenario) => {
  const visited: string[] = [];
  const waits: number[] = [];
  const supportCalls: Json[] = [];
  const providerCalls: Json[] = [];
  const providerQueue = [...scenario.provider];
  let data: Json = {
    requestId: 'req-1',
    service: 'automotive-data-center',
    operation: 'get-vehicle-status',
    parameters: { vehicleId: 'vehicle-12345' },
  };
  let name = definition.StartAt;

  for (let steps = 0; steps < 100; steps += 1) {
    const state = definition.States[name];
    visited.push(name);
    if (state.Type === 'Fail') return { visited, waits, supportCalls, providerCalls, failed: state.Error, data };

    let next = state.Next;
    if (state.Type === 'Pass') {
      const value = state.Result ?? resolveParams(state.Parameters, data);
      data = assign(data, state.ResultPath, value);
    } else if (state.Type === 'Wait') {
      waits.push(lookup(state.SecondsPath as string, data));
    } else if (state.Type === 'Choice') {
      const hit = state.Choices?.find((c) => matches(c, data));
      next = hit ? hit.Next : state.Default;
    } else if (state.Type === 'Task') {
      const payload = resolveParams(state.Parameters.Payload, data);
      const fn = state.Parameters.FunctionName as string;
      let result: Json;
      let error: string | undefined;
      if (fn.includes('ValidateRequest')) result = scenario.validate ?? { outcome: 'VALID' };
      else if (fn.includes('AuthorizeRequest')) result = scenario.authorize ?? { outcome: 'AUTHORIZED' };
      else if (fn.includes('InvokeProvider')) {
        providerCalls.push(payload);
        const item = providerQueue.shift() as Json;
        if (item?.throws) error = item.throws;
        else result = item;
      } else {
        supportCalls.push(payload);
        if (payload.action === scenario.failSupportAction) error = 'States.TaskFailed';
        result = { action: payload.action };
      }
      const catcher = error
        ? state.Catch?.find((c) => c.ErrorEquals.includes(error as string) || c.ErrorEquals.includes('States.ALL'))
        : undefined;
      if (error && !catcher) throw new Error(`Unhandled ${error} in ${name}`);
      if (catcher) {
        data = assign(data, catcher.ResultPath, { Error: error });
        next = catcher.Next;
      } else {
        data = assign(data, state.ResultPath, { Payload: result });
      }
    }

    if (state.End) return { visited, waits, supportCalls, providerCalls, failed: undefined, data };
    name = next as string;
  }
  throw new Error('Workflow did not terminate');
};

const rateLimited = (retryAfterSeconds?: number) => ({
  outcome: 'RETRYABLE', statusCode: 429, ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
});
const serverError = { outcome: 'RETRYABLE', statusCode: 503 };
const success = { outcome: 'SUCCEEDED', data: { vehicleId: 'vehicle-12345' } };

describe('retrieval workflow paths (simulated from the ASL definition)', () => {
  it('stores the result and marks SUCCEEDED on the happy path', () => {
    const r = run({ provider: [success] });
    expect(r.failed).toBeUndefined();
    expect(r.visited).toEqual(expect.arrayContaining(['NormalizeResult', 'StoreResult', 'MarkSuccess']));
    expect(r.supportCalls.map((c) => c.action)).toEqual([
      'MARK_RUNNING', 'UPDATE_ATTEMPTS', 'NORMALIZE', 'STORE_RESULT', 'MARK_SUCCESS',
    ]);
    expect(r.waits).toEqual([]);
  });

  it('rejects invalid requests without calling the provider', () => {
    const r = run({ validate: { outcome: 'INVALID' }, provider: [] });
    expect(r.failed).toBe('ExternalDataRetrievalFailed');
    expect(r.providerCalls).toHaveLength(0);
  });

  it('rejects unauthorized requests without calling the provider', () => {
    const r = run({ authorize: { outcome: 'DENIED' }, provider: [] });
    expect(r.failed).toBe('ExternalDataRetrievalFailed');
    expect(r.providerCalls).toHaveLength(0);
    expect(r.visited).not.toContain('InvokeProvider');
  });

  it('waits with exponential backoff on 5xx and then succeeds', () => {
    const r = run({ provider: [serverError, serverError, success] });
    expect(r.waits).toEqual([1, 2]);
    expect(r.providerCalls).toHaveLength(3);
    expect(r.failed).toBeUndefined();
  });

  it('respects Retry-After on 429 and then succeeds', () => {
    const r = run({ provider: [rateLimited(7), success] });
    expect(r.waits).toEqual([7]);
    expect(r.failed).toBeUndefined();
  });

  it('stops after the retry limit with a rate-limit error on repeated 429', () => {
    const r = run({ provider: [rateLimited(), rateLimited(), rateLimited()] });
    expect(r.providerCalls).toHaveLength(3);
    expect(r.waits).toEqual([1, 2]);
    expect(r.visited).toContain('SetRateLimitExhaustedError');
    expect(r.data.workflowError.code).toBe('PROVIDER_RATE_LIMIT_EXHAUSTED');
    expect(r.failed).toBe('ExternalDataRetrievalFailed');
  });

  it('stops after the retry limit with a retries-exhausted error on repeated 5xx', () => {
    const r = run({ provider: [serverError, serverError, serverError] });
    expect(r.data.workflowError.code).toBe('PROVIDER_RETRIES_EXHAUSTED');
    expect(r.failed).toBe('ExternalDataRetrievalFailed');
  });

  it('retries a provider task timeout and then fails when retries run out', () => {
    const r = run({ provider: [{ throws: 'States.Timeout' }, { throws: 'States.Timeout' }, { throws: 'States.Timeout' }] });
    expect(r.providerCalls).toHaveLength(3);
    expect(r.visited).toContain('SetRetriesExhaustedError');
    expect(r.failed).toBe('ExternalDataRetrievalFailed');
  });

  it('does not retry permanent provider failures', () => {
    const r = run({ provider: [{ outcome: 'FAILED', statusCode: 400 }] });
    expect(r.providerCalls).toHaveLength(1);
    expect(r.waits).toEqual([]);
    expect(r.failed).toBe('ExternalDataRetrievalFailed');
    expect(r.supportCalls.at(-1)?.action).toBe('MARK_FAILED');
  });

  it('marks the request failed when storing the result fails', () => {
    const r = run({ provider: [success], failSupportAction: 'STORE_RESULT' });
    expect(r.visited).not.toContain('MarkSuccess');
    expect(r.failed).toBe('ExternalDataRetrievalFailed');
  });
});

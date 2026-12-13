import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { DynamoDBStorageService } from './dynamodb-storage.service';
import type { RetrievalRequest } from './interface/retrieval-request.interface';

describe('DynamoDBStorageService', () => {
  const request: RetrievalRequest = {
    requestId: 'request-1',
    service: 'automotive-data-center',
    operation: 'get-vehicle-status',
    parameters: { vehicleId: 'vehicle-1' },
    status: 'PENDING',
    createdAt: '2026-01-01T00:00:00.000Z',
    attempts: 0,
  };
  const previousTableName = process.env.EDR_REQUESTS_TABLE;

  beforeEach(() => {
    process.env.EDR_REQUESTS_TABLE = 'edr-requests-test';
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (previousTableName === undefined) {
      delete process.env.EDR_REQUESTS_TABLE;
    } else {
      process.env.EDR_REQUESTS_TABLE = previousTableName;
    }
  });

  it('creates a request item keyed by requestId', async () => {
    const send = jest
      .spyOn(DynamoDBDocumentClient.prototype, 'send')
      .mockResolvedValue({} as never);
    const storage = new DynamoDBStorageService();

    await storage.createRequest(request);

    const command = send.mock.calls[0][0];
    expect(command).toBeInstanceOf(PutCommand);
    if (command instanceof PutCommand) {
      expect(command.input).toMatchObject({
        TableName: 'edr-requests-test',
        Item: request,
        ConditionExpression: 'attribute_not_exists(#requestId)',
      });
    }
  });

  it('reads a request consistently by its requestId', async () => {
    const send = jest
      .spyOn(DynamoDBDocumentClient.prototype, 'send')
      .mockResolvedValue({ Item: request } as never);
    const storage = new DynamoDBStorageService();

    await expect(storage.getRequest('request-1')).resolves.toEqual(request);

    const command = send.mock.calls[0][0];
    expect(command).toBeInstanceOf(GetCommand);
    if (command instanceof GetCommand) {
      expect(command.input).toMatchObject({
        TableName: 'edr-requests-test',
        Key: { requestId: 'request-1' },
        ConsistentRead: true,
      });
    }
  });

  it('persists attempts, result, and terminal status updates', async () => {
    const send = jest
      .spyOn(DynamoDBDocumentClient.prototype, 'send')
      .mockResolvedValue({} as never);
    const storage = new DynamoDBStorageService();
    const result = {
      data: { vehicleId: 'vehicle-1' },
      retrievedAt: '2026-01-01T00:00:00.000Z',
      source: 'automotive-data-center',
    };

    await storage.markRunning('request-1');
    await storage.updateAttempts('request-1', 2);
    await storage.storeResult('request-1', result);
    await storage.markSuccess('request-1', '2026-01-01T00:01:00.000Z');
    await storage.markFailed(
      'request-1',
      { code: 503, message: 'Provider failed' },
      '2026-01-01T00:02:00.000Z',
    );

    expect(send).toHaveBeenCalledTimes(5);
    const commands: unknown[] = send.mock.calls.map(([command]) => command);
    expect(commands.every((command) => command instanceof UpdateCommand)).toBe(
      true,
    );
    const updateCommands = commands.filter(
      (command): command is UpdateCommand => command instanceof UpdateCommand,
    );
    expect(updateCommands.map(({ input }) => input.UpdateExpression)).toEqual([
      'SET #status = :running',
      'SET #attempts = :attempts',
      'SET #result = :result',
      'SET #status = :status, #completedAt = :completedAt',
      'SET #status = :status, #error = :error, #completedAt = :completedAt',
    ]);
    expect(updateCommands[0].input.ConditionExpression).toBe('#status = :pending');
    expect(updateCommands[0].input.ExpressionAttributeValues).toMatchObject({
      ':pending': 'PENDING',
      ':running': 'RUNNING',
    });
    expect(updateCommands[1].input.ExpressionAttributeValues).toMatchObject({
      ':attempts': 2,
      ':running': 'RUNNING',
    });
    expect(updateCommands[2].input.ExpressionAttributeValues).toMatchObject({
      ':result': result,
    });
    expect(updateCommands[3].input.ExpressionAttributeValues).toMatchObject({
      ':status': 'SUCCEEDED',
    });
    expect(updateCommands[4].input.ExpressionAttributeValues).toMatchObject({
      ':status': 'FAILED',
      ':error': { code: 503, message: 'Provider failed' },
    });
  });
});

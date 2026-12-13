import {
  ConflictException,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { DynamoDBStorageService } from './dynamodb-storage.service';
import { RequestsService } from './requests.service';
import type { RetrievalRequest } from './interface/retrieval-request.interface';

describe('RequestsService', () => {
  const previousStateMachineArn = process.env.EDR_STATE_MACHINE_ARN;
  const request: RetrievalRequest = {
    requestId: 'request-1',
    service: 'automotive-data-center',
    operation: 'get-vehicle-status',
    parameters: { vehicleId: 'vehicle-1' },
    status: 'SUCCEEDED',
    createdAt: '2026-01-01T00:00:00.000Z',
    completedAt: '2026-01-01T00:01:00.000Z',
    attempts: 1,
    result: { data: { vehicleId: 'vehicle-1' } },
  };

  beforeEach(() => {
    process.env.EDR_STATE_MACHINE_ARN = 'arn:aws:states:region:account:stateMachine:edr';
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (previousStateMachineArn === undefined) {
      delete process.env.EDR_STATE_MACHINE_ARN;
    } else {
      process.env.EDR_STATE_MACHINE_ARN = previousStateMachineArn;
    }
  });

  function createService() {
    const storage = new DynamoDBStorageService();
    const service = new RequestsService(storage);
    return { service, storage };
  }

  it('saves a pending request and starts Step Functions without passing secrets', async () => {
    const { service, storage } = createService();
    const createRequest = jest
      .spyOn(storage, 'createRequest')
      .mockResolvedValue(undefined);
    const send = jest
      .spyOn(SFNClient.prototype, 'send')
      .mockResolvedValue({ executionArn: 'execution-arn' } as never);
    const dto = {
      service: 'automotive-data-center',
      operation: 'get-vehicle-status',
      parameters: { vehicleId: 'vehicle-1' },
    };

    const response = await service.createRequest(dto);

    expect(response).toEqual({
      requestId: expect.any(String),
      status: 'PENDING',
      message: 'Request accepted for processing',
    });
    const savedRequest = createRequest.mock.calls[0][0];
    expect(savedRequest).toMatchObject({ status: 'PENDING', ...dto });

    const command = send.mock.calls[0][0];
    expect(command).toBeInstanceOf(StartExecutionCommand);
    if (command instanceof StartExecutionCommand) {
      expect(command.input.stateMachineArn).toBe(
        process.env.EDR_STATE_MACHINE_ARN,
      );
      expect(command.input.name).toBe(savedRequest.requestId);
      expect(command.input.input).toBe(
        JSON.stringify({
          requestId: savedRequest.requestId,
          service: dto.service,
          operation: dto.operation,
          parameters: dto.parameters,
        }),
      );
      expect(JSON.parse(command.input.input ?? '{}')).not.toHaveProperty(
        'apiKey',
      );
    }
    expect(createRequest.mock.invocationCallOrder[0]).toBeLessThan(
      send.mock.invocationCallOrder[0],
    );
  });

  it('marks a request failed when Step Functions cannot start', async () => {
    const { service, storage } = createService();
    const createRequest = jest
      .spyOn(storage, 'createRequest')
      .mockResolvedValue(undefined);
    const markFailed = jest
      .spyOn(storage, 'markFailed')
      .mockResolvedValue(undefined);
    jest
      .spyOn(SFNClient.prototype, 'send')
      .mockImplementation(() => { throw new Error('Step Functions unavailable'); });

    await expect(
      service.createRequest({
        service: 'automotive-data-center',
        operation: 'get-vehicle-status',
        parameters: { vehicleId: 'vehicle-1' },
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    const savedRequest = createRequest.mock.calls[0][0];
    expect(markFailed).toHaveBeenCalledWith(
      savedRequest.requestId,
      {
        code: 500,
        message: 'Workflow execution could not be started',
      },
      expect.any(String),
      true,
    );
  });

  it('does not start a workflow when persistence fails', async () => {
    const { service, storage } = createService();
    jest.spyOn(storage, 'createRequest').mockRejectedValue(new Error('DynamoDB unavailable'));
    const send = jest.spyOn(SFNClient.prototype, 'send');

    await expect(service.createRequest({
      service: 'automotive-data-center',
      operation: 'get-vehicle-status',
      parameters: { vehicleId: 'vehicle-1' },
    })).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(send).not.toHaveBeenCalled();
  });

  it('reports an error when startup fails and the failure cannot be saved', async () => {
    const { service, storage } = createService();
    jest.spyOn(storage, 'createRequest').mockResolvedValue(undefined);
    jest.spyOn(storage, 'markFailed').mockRejectedValue(new Error('DynamoDB unavailable'));
    jest.spyOn(SFNClient.prototype, 'send').mockImplementation(() => { throw new Error('start failed'); });

    await expect(service.createRequest({
      service: 'automotive-data-center',
      operation: 'get-vehicle-status',
      parameters: { vehicleId: 'vehicle-1' },
    })).rejects.toBeInstanceOf(InternalServerErrorException);
  });

  it('does not mark an already existing execution failed', async () => {
    const { service, storage } = createService();
    jest.spyOn(storage, 'createRequest').mockResolvedValue(undefined);
    const markFailed = jest.spyOn(storage, 'markFailed');
    const error = new Error('Already exists');
    error.name = 'ExecutionAlreadyExists';
    const send = jest.spyOn(SFNClient.prototype, 'send').mockImplementation(() => { throw error; });

    await expect(service.createRequest({
      service: 'automotive-data-center',
      operation: 'get-vehicle-status',
      parameters: { vehicleId: 'vehicle-1' },
    })).resolves.toMatchObject({ status: 'PENDING' });
    expect(send).toHaveBeenCalledTimes(1);
    expect(markFailed).not.toHaveBeenCalled();
  });

  it('preserves a workflow that progressed while the start response failed', async () => {
    const { service, storage } = createService();
    jest.spyOn(storage, 'createRequest').mockResolvedValue(undefined);
    const conditionalError = new Error('status changed');
    conditionalError.name = 'ConditionalCheckFailedException';
    jest.spyOn(storage, 'markFailed').mockRejectedValue(conditionalError);
    jest.spyOn(storage, 'getRequest').mockResolvedValue({ ...request, status: 'RUNNING' });
    jest.spyOn(SFNClient.prototype, 'send').mockImplementation(() => { throw new Error('connection lost'); });

    await expect(service.createRequest({
      service: 'automotive-data-center',
      operation: 'get-vehicle-status',
      parameters: { vehicleId: 'vehicle-1' },
    })).resolves.toMatchObject({ status: 'PENDING' });
  });

  it('returns a request read from shared storage', async () => {
    const { service, storage } = createService();
    const getRequest = jest
      .spyOn(storage, 'getRequest')
      .mockResolvedValue(request);

    await expect(service.getRequestById('request-1')).resolves.toEqual(request);
    expect(getRequest).toHaveBeenCalledWith('request-1');
  });

  it('preserves the not-found behavior for missing requests', async () => {
    const { service, storage } = createService();
    jest.spyOn(storage, 'getRequest').mockResolvedValue(undefined);

    await expect(service.getRequestById('missing')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('returns the result shape for successful requests', async () => {
    const { service, storage } = createService();
    jest.spyOn(storage, 'getRequest').mockResolvedValue(request);

    await expect(service.getRequestResult('request-1')).resolves.toEqual({
      requestId: 'request-1',
      status: 'SUCCEEDED',
      result: request.result,
    });
  });

  it.each(['PENDING', 'RUNNING'] as const)('returns conflict for %s requests', async (status) => {
    const { service, storage } = createService();
    jest.spyOn(storage, 'getRequest').mockResolvedValue({
      ...request,
      status,
    });

    await expect(service.getRequestResult('request-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});

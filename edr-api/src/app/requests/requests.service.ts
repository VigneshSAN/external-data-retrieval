import {
    ConflictException,
    Injectable,
    InternalServerErrorException,
    NotFoundException,
    ServiceUnavailableException,
} from '@nestjs/common';
import { RetrievalRequest } from './interface/retrieval-request.interface';
import { CreateRequestDto } from './dto/create-request.dto';
import { randomUUID } from 'node:crypto';
import { SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { DynamoDBStorageService } from './dynamodb-storage.service';

@Injectable()
export class RequestsService {
    private readonly stepFunctions = new SFNClient({});

    constructor(private readonly storage: DynamoDBStorageService) {}

    async createRequest(dto: CreateRequestDto) {
        const requestId = randomUUID();

        const request: RetrievalRequest = {
            requestId,
            service: dto.service,
            operation: dto.operation,
            parameters: {
                vehicleId: dto.parameters.vehicleId
            },
            status: 'PENDING',
            createdAt: new Date().toISOString(),
            attempts: 0
        }

        await this.storage.createRequest(request);

        try {
            await this.startWorkflow(request);
        } catch (error) {
            const failure = {
                code: 500,
                message:
                    error instanceof Error
                        ? `Workflow execution could not be started: ${error.message}`
                        : 'Workflow execution could not be started',
            };

            try {
                await this.storage.markFailed(
                    requestId,
                    failure,
                    new Date().toISOString(),
                );
            } catch {
                throw new InternalServerErrorException(
                    'Workflow execution failed to start and the request failure status could not be saved',
                );
            }

            throw new ServiceUnavailableException(
                'Unable to start request processing workflow',
            );
        }

        return {
            requestId,
            status: request.status,
            message: 'Request accepted for processing'
        };
    }

    private async startWorkflow(request: RetrievalRequest): Promise<void> {
        const stateMachineArn = process.env.EDR_STATE_MACHINE_ARN;
        if (!stateMachineArn) {
            throw new Error('EDR_STATE_MACHINE_ARN environment variable is required');
        }

        await this.stepFunctions.send(
            new StartExecutionCommand({
                stateMachineArn,
                input: JSON.stringify({
                    requestId: request.requestId,
                    service: request.service,
                    operation: request.operation,
                    parameters: request.parameters,
                }),
            }),
        );
    }

    // getting the request by ID
    async getRequestById(requestId: string) {
        const request = await this.storage.getRequest(requestId);

        if(!request) {
            throw new NotFoundException(`Request with ID ${requestId} not found`);
        }

        return request;
    }

    // Getting the result of the request
    async getRequestResult(requestId: string) {
        const request = await this.storage.getRequest(requestId);

        if (!request) {
            throw new NotFoundException(
            `Request with ID ${requestId} not found`,
            );
        }

        if (request.status !== 'SUCCESS') {
            throw new ConflictException({
            message: 'Request has not completed successfully',
            requestId,
            status: request.status,
            });
        }

        return {
            requestId: request.requestId,
            status: request.status,
            result: request.result,
        };
    }

}

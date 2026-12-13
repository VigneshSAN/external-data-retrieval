import {
    ConflictException,
    Injectable,
    InternalServerErrorException,
    Logger,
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
    private readonly logger = new Logger(RequestsService.name);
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

        try {
            await this.storage.createRequest(request);
        } catch (error) {
            this.logger.error(`Could not persist request ${requestId}`, error instanceof Error ? error.stack : String(error));
            throw new ServiceUnavailableException('Unable to persist request');
        }

        try {
            await this.startWorkflow(request);
        } catch (error) {
            if (error instanceof Error && error.name === 'ExecutionAlreadyExists') {
                this.logger.warn(`Workflow execution already exists for request ${requestId}`);
                return {
                    requestId,
                    status: request.status,
                    message: 'Request accepted for processing'
                };
            }
            this.logger.error(`Could not start workflow for request ${requestId}`, error instanceof Error ? error.stack : String(error));
            const failure = {
                code: 500,
                message: 'Workflow execution could not be started',
            };

            try {
                await this.storage.markFailed(
                    requestId,
                    failure,
                    new Date().toISOString(),
                    true,
                );
            } catch (updateError) {
                if (updateError instanceof Error && updateError.name === 'ConditionalCheckFailedException') {
                    try {
                        const current = await this.storage.getRequest(requestId);
                        if (current && current.status !== 'PENDING') {
                            this.logger.warn(`Workflow already progressed for request ${requestId}`);
                            return {
                                requestId,
                                status: request.status,
                                message: 'Request accepted for processing'
                            };
                        }
                    } catch (readError) {
                        this.logger.error(`Could not read request ${requestId} after startup failure`, readError instanceof Error ? readError.stack : String(readError));
                    }
                }
                this.logger.error(`Could not mark request ${requestId} failed after startup failure`, updateError instanceof Error ? updateError.stack : String(updateError));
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
                name: request.requestId,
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
        const request = await this.readRequest(requestId);

        if(!request) {
            throw new NotFoundException(`Request with ID ${requestId} not found`);
        }

        return request;
    }

    // Getting the result of the request
    async getRequestResult(requestId: string) {
        const request = await this.readRequest(requestId);

        if (!request) {
            throw new NotFoundException(
            `Request with ID ${requestId} not found`,
            );
        }

        if (request.status !== 'SUCCEEDED') {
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

    private async readRequest(requestId: string): Promise<RetrievalRequest | undefined> {
        try {
            return await this.storage.getRequest(requestId);
        } catch (error) {
            this.logger.error(`Could not read request ${requestId}`, error instanceof Error ? error.stack : String(error));
            throw new ServiceUnavailableException('Unable to retrieve request');
        }
    }
}

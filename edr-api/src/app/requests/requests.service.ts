import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { RetrievalRequest } from './interface/retrieval-request.interface';
import { CreateRequestDto } from './dto/create-request.dto';
import { randomUUID } from 'node:crypto';
import { AutomotiveProviderService, ProviderError } from '../provider/automotive-provider.service';

@Injectable()
export class RequestsService {
    private readonly requests = new Map<string, RetrievalRequest>();

    private readonly maxAttempts = 3;

    constructor(private readonly automotiveProvider: AutomotiveProviderService) {}

    createRequest(dto: CreateRequestDto) {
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

        this.requests.set(requestId, request);

        // Start background processing without blocking the response
        setImmediate(() => {
            void this.processRequest(requestId);
        });

        return {
            requestId,
            status: request.status,
            message: 'Request accepted for processing'
        };
    }


    // Background processing of requests
    private async processRequest(requestId: string): Promise<void> {
        const request = this.requests.get(requestId);

        if(!request) return;

        for(let attempt = 1; attempt <= this.maxAttempts; attempt++) {
            request.attempts = attempt;

            try {
                const providerResult = await this.callProviderWithTimeout(
                    request.operation,
                    request.parameters.vehicleId
                )

                request.result = this.normalizeResult(providerResult);
                request.status = 'SUCCESS';
                request.completedAt = new Date().toISOString();

                return;
            } catch (error) {

                const retryable = error instanceof ProviderError && 
                (error.statusCode === 429 || error.statusCode >= 500);

                if(!retryable || attempt === this.maxAttempts) {
                    request.status = 'FAILED';
                    request.completedAt = new Date().toISOString();

                    request.error = {
                        code: error instanceof ProviderError ? error.statusCode : 500,
                        message: error instanceof ProviderError ? error.message : 'Unknown provider error'
                    };

                    return;
                }

                const exponentialDelay = 1000 * Math.pow(2, attempt - 1);

                const retryDelay = error instanceof ProviderError && error.retryAfterSeconds
                    ? error.retryAfterSeconds * 1000
                    : exponentialDelay;

                await this.delay(retryDelay);

            }
        }
    }

    // Timeout handling for provider calls
    private async callProviderWithTimeout(
        operation: string,
        vehicleId: string,
        ): Promise<Record<string, unknown>> {
            const timeoutMilliseconds = 3000;
            const controller = new AbortController();

            const timeout = setTimeout(() => {
                console.log('Provider timeout triggered');
                controller.abort();
            }, timeoutMilliseconds);

            try {
                return await this.automotiveProvider.retrieveData(
                operation,
                vehicleId,
                controller.signal,
                );
            } catch (error) {
                if (controller.signal.aborted) {
                throw new ProviderError(
                    'Automotive provider request timed out',
                    504,
                );
                }

                throw error;
            } finally {
                clearTimeout(timeout);
            }
    }

    private delay(milliseconds: number): Promise<void> {
        return new Promise((resolve) => setTimeout(resolve, milliseconds));
    }

    // Normalizing the result
    private normalizeResult(providerResult: Record<string, unknown>): Record<string, unknown> {
        // Implement the normalization logic here
        const result: Record<string, unknown> = {
            data: providerResult,
            retrievedAt: new Date().toISOString(),
            source: 'automotive-data-center'
        }

        return result;
    }

    // getting the request by ID
    getRequestById(requestId: string) {
        const request = this.requests.get(requestId)

        if(!request) {
            throw new NotFoundException(`Request with ID ${requestId} not found`);
        }

        return request;
    }

    // Getting the result of the request
    getRequestResult(requestId: string) {
        const request = this.requests.get(requestId);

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

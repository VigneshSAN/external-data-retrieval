import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { RetrievalRequest } from './interface/retrieval-request.interface';
import { CreateRequestDto } from './dto/create-request.dto';
import { randomUUID } from 'node:crypto';

@Injectable()
export class RequestsService {
    private readonly requests = new Map<string, RetrievalRequest>();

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
            createdAt: new Date().toISOString()
        }

        this.requests.set(requestId, request);

        return request;
    }

    getRequestById(requestId: string) {
        const request = this.requests.get(requestId)

        if(!request) {
            throw new NotFoundException(`Request with ID ${requestId} not found`);
        }

        return request;
    }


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

import { Injectable } from '@nestjs/common';

export class ProviderError extends Error {

    constructor(message: string,
        private readonly statusCode: number,
        private readonly retryAfterSeconds?: number
    ) {
        super();
        this.name = "ProviderError";
    }
}

@Injectable()
export class AutomotiveProviderService {

    async retriveData(operation: string, vehicleId: string): Promise<Record<string, unknown>> {

        if(vehicleId === "vehicle-invalid") {
            throw new ProviderError("Invalid Vehicle Identifier!", 400);
        }

        if(vehicleId === "vehicle-unauthorized") {
            throw new ProviderError("Provider Authroization Failed", 403)
        }

        // Simulate rate limiting
        if (vehicleId === 'vehicle-429') {
            throw new ProviderError(
                'Provider rate limit exceeded',
                429,
                5,
            );
        }

        // Simulate temporary server failure
        if (vehicleId === 'vehicle-500') {
            throw new ProviderError(
                'Automotive provider temporarily unavailable',
                500,
            );
        }

        // Simulate timeout
        if (vehicleId === 'vehicle-timeout') {
            throw new ProviderError(
                'Automotive provider request timed out',
                504,
            );
        }

        // Successful fictional responses
        switch (operation) {
            case 'get-vehicle-status':
                return {
                vehicleId,
                vehicleStatus: 'ACTIVE',
                manufacturer: 'Example Motors',
                model: 'EV-X1',
                year: 2025,
                };

            case 'get-service-history':
                return {
                vehicleId,
                serviceRecords: [
                    {
                    date: '2025-01-15',
                    description: 'Scheduled maintenance',
                    mileage: 10000,
                    },
                    {
                    date: '2025-07-20',
                    description: 'Battery inspection',
                    mileage: 15000,
                    },
                ],
                };

            case 'get-recall-data':
                return {
                vehicleId,
                recalls: [],
                recallStatus: 'NO_ACTIVE_RECALLS',
                };

            default:
                throw new ProviderError(
                'Unsupported automotive operation',
                400,
                );
            }

    }
}

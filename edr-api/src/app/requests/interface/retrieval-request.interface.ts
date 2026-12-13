export interface RetrievalRequest {
    requestId: string;
    service: string;
    operation: string;
    parameters: {
        vehicleId: string;
    }
    status: RequestStatus;
    createdAt: string;
    completedAt?: string;

    attempts: number;
    result?: Record<string, unknown>;

    error?: {
        code: number;
        message: string;
    }
}

export type RequestStatus = 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';
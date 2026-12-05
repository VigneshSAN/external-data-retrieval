export interface RetrievalRequest {
    requestId: string;
    service: string;
    operation: string;
    parameters: {
        vehicleId: string;
    }
    status: RequestStatus;
    createdAt: string;
    result?: Record<string, unknown>
}

export type RequestStatus = 'PENDING' | 'RUNNING' | 'SUCCESS' | 'FAILED';
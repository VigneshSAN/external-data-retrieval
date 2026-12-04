export interface RetrievalRequest {
    requestId: string;
    service: string;
    operation: string;
    parameters: {
        vehicleId: string;
    }
    status: RequestStatus;
    createdAt: string;
}

export type RequestStatus = 'PENDING' | 'RUNNING' | 'SUCCESS' | 'FAILED';
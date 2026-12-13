import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { Injectable } from '@nestjs/common';
import type { RetrievalRequest } from './interface/retrieval-request.interface';

@Injectable()
export class DynamoDBStorageService {
  private readonly client = DynamoDBDocumentClient.from(new DynamoDBClient({}));

  async createRequest(request: RetrievalRequest): Promise<void> {
    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: request,
        ConditionExpression: 'attribute_not_exists(#requestId)',
        ExpressionAttributeNames: { '#requestId': 'requestId' },
      }),
    );
  }

  async markRunning(requestId: string): Promise<void> {
    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { requestId },
        UpdateExpression: 'SET #status = :running',
        ConditionExpression: '#status = :pending',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':pending': 'PENDING',
          ':running': 'RUNNING',
        },
      }),
    );
  }

  async getRequest(requestId: string): Promise<RetrievalRequest | undefined> {
    const response = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { requestId },
        ConsistentRead: true,
      }),
    );

    return response.Item as RetrievalRequest | undefined;
  }

  async updateAttempts(requestId: string, attempts: number): Promise<void> {
    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { requestId },
        UpdateExpression: 'SET #attempts = :attempts',
        ConditionExpression: 'attribute_exists(#requestId) AND #status = :running',
        ExpressionAttributeNames: {
          '#attempts': 'attempts',
          '#requestId': 'requestId',
          '#status': 'status',
        },
        ExpressionAttributeValues: { ':attempts': attempts, ':running': 'RUNNING' },
      }),
    );
  }

  async storeResult(
    requestId: string,
    result: Record<string, unknown>,
  ): Promise<void> {
    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { requestId },
        UpdateExpression: 'SET #result = :result',
        ConditionExpression: 'attribute_exists(#requestId)',
        ExpressionAttributeNames: {
          '#requestId': 'requestId',
          '#result': 'result',
        },
        ExpressionAttributeValues: { ':result': result },
      }),
    );
  }

  async markSuccess(
    requestId: string,
    completedAt: string,
  ): Promise<void> {
    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { requestId },
        UpdateExpression: 'SET #status = :status, #completedAt = :completedAt',
        ConditionExpression: 'attribute_exists(#requestId)',
        ExpressionAttributeNames: {
          '#completedAt': 'completedAt',
          '#requestId': 'requestId',
          '#status': 'status',
        },
        ExpressionAttributeValues: {
          ':completedAt': completedAt,
          ':status': 'SUCCEEDED',
        },
      }),
    );
  }

  async markFailed(
    requestId: string,
    error: NonNullable<RetrievalRequest['error']>,
    completedAt: string,
    onlyPending = false,
  ): Promise<void> {
    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { requestId },
        UpdateExpression:
          'SET #status = :status, #error = :error, #completedAt = :completedAt',
        ConditionExpression: onlyPending
          ? 'attribute_exists(#requestId) AND #status = :pending'
          : 'attribute_exists(#requestId) AND (#status = :pending OR #status = :running)',
        ExpressionAttributeNames: {
          '#completedAt': 'completedAt',
          '#error': 'error',
          '#requestId': 'requestId',
          '#status': 'status',
        },
        ExpressionAttributeValues: {
          ':completedAt': completedAt,
          ':error': error,
          ':status': 'FAILED',
          ':pending': 'PENDING',
          ...(!onlyPending ? { ':running': 'RUNNING' } : {}),
        },
      }),
    );
  }

  private get tableName(): string {
    const tableName = process.env.EDR_REQUESTS_TABLE;
    if (!tableName) {
      throw new Error('EDR_REQUESTS_TABLE environment variable is required');
    }

    return tableName;
  }
}

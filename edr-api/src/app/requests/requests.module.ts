import { Module } from '@nestjs/common';
import { RequestsController } from './requests.controller';
import { RequestsService } from './requests.service';
import { AuthorizationModule } from '../authorization/authorization.module';
import { DynamoDBStorageService } from './dynamodb-storage.service';

@Module({
  imports: [AuthorizationModule],
  controllers: [RequestsController],
  providers: [RequestsService, DynamoDBStorageService],
})
export class RequestsModule {}

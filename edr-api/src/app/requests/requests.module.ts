import { Module } from '@nestjs/common';
import { RequestsController } from './requests.controller';
import { RequestsService } from './requests.service';
import { ProviderModule } from '../provider/provider.module';
import { AuthorizationModule } from '../authorization/authorization.module';

@Module({
  imports: [ProviderModule, AuthorizationModule],
  controllers: [RequestsController],
  providers: [RequestsService],
})
export class RequestsModule {}

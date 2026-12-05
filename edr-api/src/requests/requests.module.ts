import { Module } from '@nestjs/common';
import { RequestsController } from './requests.controller';
import { RequestsService } from './requests.service';
import { ProviderModule } from '../provider/provider.module';

@Module({
  imports: [ProviderModule],
  controllers: [RequestsController],
  providers: [RequestsService],
})
export class RequestsModule {}

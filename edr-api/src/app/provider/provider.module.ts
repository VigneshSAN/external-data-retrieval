import { Module } from '@nestjs/common';
import { AutomotiveProviderService } from './automotive-provider.service';

@Module({
  providers: [AutomotiveProviderService],
  exports: [AutomotiveProviderService]
})
export class ProviderModule {}

import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { RequestsModule } from './requests/requests.module';
import { ConfigModule } from '@nestjs/config';

// API-level rate limiting is enforced by API Gateway stage throttling
// (see infrastructure/terraform/apigateway.tf), not in the application.
@Module({
  imports: [RequestsModule,
    ConfigModule.forRoot({
      isGlobal: true
    }),
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}


import {
  Injectable,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class AuthorizationService {
  constructor(
    private readonly configService: ConfigService,
  ) {}

  private readonly allowedOperations = [
    'get-vehicle-status',
    'get-service-history',
    'get-recall-data',
  ];

  authorize(
    apiKey: string | undefined,
    service: string,
    operation: string,
  ): void {
    const expectedApiKey =
      this.configService.get<string>('EDR_API_KEY');

    if (!expectedApiKey || !apiKey || apiKey !== expectedApiKey) {
      throw new UnauthorizedException(
        'Invalid API credentials',
      );
    }

    if (
      service !== 'automotive-data-center' ||
      !this.allowedOperations.includes(operation)
    ) {
      throw new ForbiddenException(
        'Caller is not authorized for this service or operation',
      );
    }
  }
}

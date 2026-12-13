import 'reflect-metadata';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import serverlessExpress from '@codegenie/serverless-express';
import { AppModule } from './app/app.module';
import { loadApiKeyFromSecret } from './app/authorization/api-key-secret';

type LambdaHandler = (event: unknown, context: unknown) => Promise<unknown>;

let cachedHandler: Promise<LambdaHandler> | undefined;

async function bootstrap(): Promise<LambdaHandler> {
  await loadApiKeyFromSecret();

  const app = await NestFactory.create(AppModule, {
    logger: ['log', 'warn', 'error'],
  });
  // API Gateway routes are /requests/..., so no global prefix here.
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  await app.init();

  const expressApp = app.getHttpAdapter().getInstance();
  const handler = serverlessExpress({ app: expressApp });
  Logger.log('API Lambda initialised', 'Bootstrap');
  return (event, context) =>
    (handler as unknown as (e: unknown, c: unknown) => Promise<unknown>)(
      event,
      context,
    );
}

export const handler: LambdaHandler = async (event, context) => {
  cachedHandler ??= bootstrap().catch((error) => {
    // Allow the next invocation to retry initialisation.
    cachedHandler = undefined;
    throw error;
  });
  return (await cachedHandler)(event, context);
};

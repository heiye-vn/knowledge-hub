import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { Logger, ValidationPipe } from '@nestjs/common';
import {
  shutdownLangfuseTracing,
  startLangfuseTracing,
} from './observability/langfuse.js';

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  startLangfuseTracing();

  const app = await NestFactory.create(AppModule);

  const allowedOrigins = (process.env.CORS_ORIGINS ?? 'http://localhost:5173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  app.enableCors({
    origin:
      allowedOrigins.length === 1 && allowedOrigins[0] === '*'
        ? true
        : allowedOrigins,
    credentials: true,
    exposedHeaders: [
      'Content-Disposition',
      'X-Audit-Export-Count',
      'X-Audit-Export-Truncated',
    ],
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  await app.listen(process.env.PORT ?? 3000);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.log(`收到 ${signal}，正在关闭应用并刷新观测数据`);
    try {
      await app.close();
    } finally {
      await shutdownLangfuseTracing();
    }
    process.exit(0);
  };
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      void shutdown(signal);
    });
  }
}

await bootstrap().catch(async (error: unknown) => {
  Logger.error(
    error instanceof Error ? error.stack : String(error),
    'Bootstrap',
  );
  await shutdownLangfuseTracing();
  process.exitCode = 1;
});

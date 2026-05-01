import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { GraphQLModule } from '@nestjs/graphql';
import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { ThrottlerModule } from '@nestjs/throttler';
import { GqlThrottlerGuard } from './common/guards/gql-throttler.guard';
import { APP_GUARD } from '@nestjs/core';
import { join } from 'path';
import { HttpLoggerMiddleware } from './common/middleware/http-logger.middleware';
import { HealthModule } from './modules/health/health.module';
import { MetricsModule } from './modules/metrics/metrics.module';

import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AppResolver } from './app.resolver';
import { DatabaseModule } from './database/database.module';
import { UsersModule } from './modules/users/users.module';
import { AuthModule } from './modules/auth/auth.module';
import { ProductsModule } from './modules/products/products.module';
import { ProductsLoader } from './modules/products/products.loader';
import { OrdersModule } from './modules/orders/orders.module';
import { FilesModule } from './modules/files/files.module';
import { RabbitmqModule } from './modules/rabbitmq/rabbitmq.module';
import { WorkerModule } from './modules/worker/worker.module';
import { AuditLogModule } from './common/audit/audit-log.module';

const isProd = process.env.NODE_ENV === 'production';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: [
        `.env.${process.env.NODE_ENV}.local`,
        `.env.${process.env.NODE_ENV ?? 'local'}`,
        '.env',
      ],
    }),
    // Rate limiting: two named throttlers
    // - "default" (global): 100 req / 15 min  — general API traffic
    // - "strict"           :  10 req / 1 min   — used on auth/payment endpoints
    ThrottlerModule.forRoot([
      { name: 'default', ttl: 900_000, limit: 100 },
      { name: 'strict', ttl: 60_000, limit: 10 },
    ]),
    GraphQLModule.forRootAsync<ApolloDriverConfig>({
      driver: ApolloDriver,
      imports: [ProductsModule],
      useFactory: (productsLoader: ProductsLoader) => ({
        autoSchemaFile:
          process.env.NODE_ENV === 'production' ? true : join(process.cwd(), 'src/schema.gql'),
        sortSchema: true,
        // Disable playground and introspection in production to avoid schema disclosure
        playground: !isProd,
        introspection: !isProd,
        context: ({ req, res }: { req: unknown; res: unknown }) => ({
          req,
          res,
          loaders: {
            productLoader: productsLoader.createProductLoader(),
          },
        }),
      }),
      inject: [ProductsLoader],
    }),
    HealthModule,
    MetricsModule,
    AuditLogModule,
    DatabaseModule,
    RabbitmqModule,
    UsersModule,
    AuthModule,
    ProductsModule,
    OrdersModule,
    FilesModule,
    WorkerModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    AppResolver,
    // GqlThrottlerGuard extends ThrottlerGuard to handle GraphQL execution context
    // where req lives in ctx.req rather than directly on the execution context.
    { provide: APP_GUARD, useClass: GqlThrottlerGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(HttpLoggerMiddleware).forRoutes('*');
  }
}

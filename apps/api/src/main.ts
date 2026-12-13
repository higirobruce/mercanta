import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";
import { OutboxRelay } from "./outbox/relay.js";
import { FiscalService } from "./fiscal/fiscal.service.js";
import { PrismaService } from "./prisma.service.js";

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { logger: ["error", "warn", "log"] });
  app.setGlobalPrefix("api/v1");
  app.enableCors({ origin: true });
  app.get(FiscalService).start();
  if (process.env.REDIS_URL) {
    const relay = new OutboxRelay(app.get(PrismaService), process.env.REDIS_URL);
    relay.start();
    app.enableShutdownHooks();
    process.once("SIGTERM", () => void relay.close());
  }
  await app.listen(Number(process.env.API_PORT ?? 3000));
}
void bootstrap();

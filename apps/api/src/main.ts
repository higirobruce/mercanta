import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { logger: ["error", "warn", "log"] });
  app.setGlobalPrefix("api/v1");
  app.enableCors({ origin: true });
  await app.listen(Number(process.env.API_PORT ?? 3000));
}
void bootstrap();

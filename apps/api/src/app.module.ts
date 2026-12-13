import { Module } from "@nestjs/common";
import { AdminController } from "./admin/admin.controller.js";
import { AdminGuard, DeviceGuard } from "./auth.js";
import { PrismaService } from "./prisma.service.js";
import { SyncController } from "./sync/sync.controller.js";
import { SyncService } from "./sync/sync.service.js";

@Module({
  controllers: [SyncController, AdminController],
  providers: [PrismaService, SyncService, DeviceGuard, AdminGuard],
})
export class AppModule {}

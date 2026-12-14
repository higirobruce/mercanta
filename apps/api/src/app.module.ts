import { Module } from "@nestjs/common";
import { AdminController } from "./admin/admin.controller.js";
import { AdminGuard, DeviceGuard } from "./auth.js";
import { MockVsdc } from "@mercanta/fiscal";
import { FISCAL_PROVIDER, FiscalService } from "./fiscal/fiscal.service.js";
import { CredentialsService } from "./credentials/credentials.service.js";
import { InventoryController } from "./inventory/inventory.controller.js";
import { simulators } from "@mercanta/payments";
import { PaymentsAdminController } from "./payments/payments.admin.controller.js";
import { PAYMENT_PROVIDERS, PaymentsService } from "./payments/payments.service.js";
import { PrismaService } from "./prisma.service.js";
import { SyncController } from "./sync/sync.controller.js";
import { SyncService } from "./sync/sync.service.js";

@Module({
  controllers: [SyncController, AdminController, InventoryController, PaymentsAdminController],
  providers: [PrismaService, PaymentsService, { provide: PAYMENT_PROVIDERS, useFactory: () => simulators() }, CredentialsService, SyncService, FiscalService, { provide: FISCAL_PROVIDER, useFactory: () => new MockVsdc() }, DeviceGuard, AdminGuard],
})
export class AppModule {}

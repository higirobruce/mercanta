import { Body, Controller, Delete, Get, Inject, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import { DeviceGuard } from "../auth.js";
import { PaymentsService } from "../payments/payments.service.js";
import { CredentialsService } from "../credentials/credentials.service.js";
import { FiscalService } from "../fiscal/fiscal.service.js";
import { SyncService } from "./sync.service.js";

@Controller("sync/terminals/:tillId")
@UseGuards(DeviceGuard)
export class SyncController {
  constructor(@Inject(SyncService) private readonly sync: SyncService, @Inject(FiscalService) private readonly fiscal: FiscalService, @Inject(CredentialsService) private readonly creds: CredentialsService, @Inject(PaymentsService) private readonly payments: PaymentsService) {}

  @Get("catalogue")
  catalogue(@Query("since") since?: string) {
    return this.sync.catalogue(since);
  }

  @Post("events")
  async events(@Req() req: { till: never }, @Body() body: unknown) {
    const result = await this.sync.ingest(req.till, body);
    await this.fiscal.fiscalizePending().catch(() => undefined); // best effort: failures stay pending and are retried by the background loop
    return result;
  }

  @Post("reservations")
  reserve(@Req() req: { till: never }, @Body() body: unknown) {
    return this.sync.reserve(req.till, body);
  }

  @Delete("reservations/:saleId")
  release(@Param("saleId") saleId: string) {
    return this.sync.release(saleId);
  }

  @Get("stock")
  stock(@Req() req: { till: never }) {
    return this.sync.stockSnapshot(req.till);
  }

  @Get("fiscal")
  async fiscalDocs(@Req() req: { till: { id: string } }, @Query("after") after = "0") {
    return this.fiscal.forTill(req.till.id, Number(after) || 0);
  }

  @Get("credentials")
  credentials(@Req() req: { till: { id: string; companyId: string; branchId: string } }) {
    return this.creds.bundleFor(req.till);
  }

  @Post("payments")
  initiatePayment(@Req() req: { till: never }, @Body() body: never) {
    return this.payments.initiate(req.till, body);
  }

  @Get("payments/:intentId")
  paymentStatus(@Req() req: { till: never }, @Param("intentId") intentId: string) {
    return this.payments.status(req.till, intentId);
  }

  @Post("payments/:intentId/cancel")
  cancelPayment(@Req() req: { till: never }, @Param("intentId") intentId: string) {
    return this.payments.cancel(req.till, intentId);
  }

  @Get("status")
  status(@Req() req: { till: never }, @Param("tillId") _id: string) {
    return this.sync.status(req.till);
  }
}

import { Body, Controller, Delete, Get, Inject, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import { DeviceGuard } from "../auth.js";
import { FiscalService } from "../fiscal/fiscal.service.js";
import { SyncService } from "./sync.service.js";

@Controller("sync/terminals/:tillId")
@UseGuards(DeviceGuard)
export class SyncController {
  constructor(@Inject(SyncService) private readonly sync: SyncService, @Inject(FiscalService) private readonly fiscal: FiscalService) {}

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

  @Get("status")
  status(@Req() req: { till: never }, @Param("tillId") _id: string) {
    return this.sync.status(req.till);
  }
}

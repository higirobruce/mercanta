import { Body, Controller, Delete, Get, Inject, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import { DeviceGuard } from "../auth.js";
import { SyncService } from "./sync.service.js";

@Controller("sync/terminals/:tillId")
@UseGuards(DeviceGuard)
export class SyncController {
  constructor(@Inject(SyncService) private readonly sync: SyncService) {}

  @Get("catalogue")
  catalogue(@Query("since") since?: string) {
    return this.sync.catalogue(since);
  }

  @Post("events")
  events(@Req() req: { till: never }, @Body() body: unknown) {
    return this.sync.ingest(req.till, body);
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

  @Get("status")
  status(@Req() req: { till: never }, @Param("tillId") _id: string) {
    return this.sync.status(req.till);
  }
}

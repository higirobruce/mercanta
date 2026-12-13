import { Body, Controller, Inject, Get, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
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

  @Get("status")
  status(@Req() req: { till: never }, @Param("tillId") _id: string) {
    return this.sync.status(req.till);
  }
}

import { BadRequestException, Body, Controller, Get, Inject, Param, Post, Query, UseGuards } from "@nestjs/common";
import { PAYMENT_METHODS, SimPaymentProvider, type PaymentMethod, type SimBehaviour } from "@mercanta/payments";
import { AdminGuard } from "../auth.js";
import { PAYMENT_PROVIDERS, PaymentsService, type Providers } from "./payments.service.js";

@Controller("admin/payments")
@UseGuards(AdminGuard)
export class PaymentsAdminController {
  constructor(@Inject(PaymentsService) private readonly payments: PaymentsService, @Inject(PAYMENT_PROVIDERS) private readonly providers: Providers) {}

  @Get()
  list(@Query("status") status?: string) { return this.payments.list(status); }

  /** Captured money with no sale behind it. */
  @Get("unused")
  unused(@Query("graceMs") graceMs?: string) { return this.payments.unused(graceMs === undefined ? undefined : Number(graceMs)); }

  @Get(":id/events")
  events(@Param("id") id: string) { return this.payments.events(id); }

  @Post(":id/reconcile")
  reconcile(@Param("id") id: string, @Body() b: { cancelIfPending?: boolean }) { return this.payments.reconcile(id, b?.cancelIfPending === true); }

  /** Demo/test switch for the simulators only. */
  @Post("sim")
  sim(@Body() b: { method: PaymentMethod; behaviour?: SimBehaviour; down?: boolean; pollsToCapture?: number; resolveLate?: { providerRef: string; outcome: "captured" | "failed" } }) {
    if (!PAYMENT_METHODS.includes(b?.method)) throw new BadRequestException({ code: "UNKNOWN_METHOD" });
    const p = this.providers[b.method];
    if (!(p instanceof SimPaymentProvider)) throw new BadRequestException({ code: "NOT_A_SIMULATOR" });
    if (b.behaviour) p.behaviour = b.behaviour;
    if (typeof b.down === "boolean") p.down = b.down;
    if (typeof b.pollsToCapture === "number") p.pollsToCapture = b.pollsToCapture;
    if (b.resolveLate) p.resolveLate(b.resolveLate.providerRef, b.resolveLate.outcome);
    return { method: b.method, behaviour: p.behaviour, down: p.down, pollsToCapture: p.pollsToCapture };
  }
}

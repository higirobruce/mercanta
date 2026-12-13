import { describe, expect, it } from "vitest";
import { RWF, priceSale } from "@mercanta/domain";
import { EscPosPrinterSimulator, printReceipt, renderReceiptText, encodeEscPos, decodeEscPosText } from "./index.js";

const item = { productId: "p", sku: "SODA", name: "Soda 500ml", unit: "pc", taxCode: "B", taxRate: "18", unitPrice: "600" };
const sale = priceSale([{ item, quantity: "3" }], RWF);
const data = { storeName: "Demo Supermarket", receiptNo: "T1-000001", tillId: "0190aaaa-0000-7000-8000-000000000001", cashierId: "c1", dateTime: "2026-12-13 10:00", sale, tendered: "2000.0000", change: "200.0000", fiscal: { status: "pending" as const } };

describe("receipt rendering", () => {
  it("matches the golden receipt and never claims fiscalization while pending", () => {
    expect(renderReceiptText(data)).toEqual([
      "Demo Supermarket",
      "Receipt T1-000001",
      "2026-12-13 10:00  Till 0190aaaa  Cashier c1",
      "-".repeat(48),
      "Soda 500ml",
      "  3 pc x 600 B                             1,800",
      "-".repeat(48),
      "TOTAL RWF                                  1,800",
      "  Tax B 18%                                  275",
      "Cash                                       2,000",
      "Change                                       200",
      "-".repeat(48),
      "NOT A FISCAL RECEIPT - fiscal submission pending",
      "Thank you",
    ]);
  });
  it("round-trips through ESC/POS bytes in the simulator", async () => {
    const p = new EscPosPrinterSimulator();
    await printReceipt(p, data);
    expect(p.jobs).toHaveLength(1);
    expect(p.jobs[0]!.lines).toEqual(renderReceiptText(data));
    expect(decodeEscPosText(encodeEscPos(["a", "b"]))).toEqual(["a", "b"]);
  });
  it("can simulate printer failure", async () => {
    const p = new EscPosPrinterSimulator();
    p.failNext = true;
    await expect(printReceipt(p, data)).rejects.toThrow("Printer offline");
    await printReceipt(p, data);
    expect(p.jobs).toHaveLength(1);
  });
});

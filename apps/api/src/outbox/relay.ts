import { Queue } from "bullmq";
import { Redis } from "ioredis";
import type { PrismaClient } from "@prisma/client";

export const OUTBOX_QUEUE = "mercanta-events";

/**
 * Transactional-outbox relay: polls unpublished outbox_event rows (oldest first),
 * enqueues each into BullMQ with jobId = event id (so a crash between enqueue and
 * mark-published re-enqueues harmlessly: BullMQ ignores a duplicate jobId), then marks it published.
 * Delivery is at-least-once; consumers must be idempotent on the event id.
 */
export class OutboxRelay {
  private readonly connection: Redis;
  private readonly queue: Queue;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly db: PrismaClient, redisUrl: string, queueName = OUTBOX_QUEUE) {
    this.connection = new Redis(redisUrl, { maxRetriesPerRequest: null, enableOfflineQueue: false, lazyConnect: false });
    this.connection.on("error", () => { /* surfaced through drain() failures; keep the process alive */ });
    this.queue = new Queue(queueName, { connection: this.connection });
  }

  /** Publish one batch. Returns how many events were published; stops at the first failure (order kept). */
  async drain(batch = 100): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let published = 0;
    try {
      const rows = await this.db.outboxEvent.findMany({ where: { publishedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: batch });
      for (const row of rows) {
        await withTimeout(this.queue.add(row.eventType, { id: row.id, aggregate: row.aggregate, eventType: row.eventType, payload: row.payload, createdAt: row.createdAt.toISOString() }, {
          jobId: row.id,
          attempts: 5,
          backoff: { type: "exponential", delay: 1000 },
          removeOnComplete: 1000,
          removeOnFail: false,
        }), 3000);
        await this.db.outboxEvent.update({ where: { id: row.id }, data: { publishedAt: new Date() } });
        published++;
      }
    } catch {
      // Redis down or transient error: rows stay unpublished and are retried on the next tick.
    } finally {
      this.running = false;
    }
    return published;
  }

  start(intervalMs = 1000): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.drain(); }, intervalMs);
    this.timer.unref();
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.queue.close().catch(() => undefined);
    this.connection.disconnect();
  }
}

/** BullMQ waits indefinitely for a dead Redis; bound each enqueue so the relay fails fast and retries next tick. */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("redis timeout")), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

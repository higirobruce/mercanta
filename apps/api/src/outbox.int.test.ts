import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { uuidv7 } from "@mercanta/domain";
import { boot, post, resetDb, saleEvent, catalogue, IDS, type Booted } from "./test-helpers.js";
import { OutboxRelay } from "./outbox/relay.js";

const REDIS = process.env.TEST_REDIS_URL ?? "redis://localhost:6379";
const QUEUE = `test-outbox-${process.pid}`;
let b: Booted;
let redis: Redis;

beforeAll(async () => { b = await boot(); redis = new Redis(REDIS, { maxRetriesPerRequest: null }); });
afterAll(async () => { await new Queue(QUEUE, { connection: redis }).obliterate({ force: true }).catch(() => undefined); redis.disconnect(); await b.close(); });
beforeEach(async () => { await resetDb(b.prisma); });

describe("outbox relay", () => {
  it("publishes each accepted sale once to BullMQ, marks it published, and a re-drain adds nothing", async () => {
    const cat = await catalogue(b.app);
    const res = await post(b.app, IDS.till1, [saleEvent(IDS.till1, 1, cat[0]!, "1"), saleEvent(IDS.till1, 2, cat[1]!, "1")]);
    expect(res.body.ackedThroughSeq).toBe(2);
    expect(await b.prisma.outboxEvent.count({ where: { publishedAt: null } })).toBe(2);

    const relay = new OutboxRelay(b.prisma, REDIS, QUEUE);
    try {
      expect(await relay.drain()).toBe(2);
      expect(await b.prisma.outboxEvent.count({ where: { publishedAt: null } })).toBe(0);
      expect(await relay.drain()).toBe(0);
      const q = new Queue(QUEUE, { connection: redis });
      const jobs = await q.getJobs(["waiting", "delayed", "active", "completed"]);
      expect(jobs.map((j) => j.data.eventType).sort()).toEqual(["sale.accepted", "sale.accepted"]);
      // A crash after enqueue but before marking published re-enqueues the same jobId: BullMQ de-duplicates.
      const row = await b.prisma.outboxEvent.findFirstOrThrow();
      await b.prisma.outboxEvent.update({ where: { id: row.id }, data: { publishedAt: null } });
      expect(await relay.drain()).toBe(1);
      expect((await q.getJobs(["waiting", "delayed", "active", "completed"])).length).toBe(2);
    } finally { await relay.close(); }
  });

  it("leaves events unpublished when Redis is unreachable and publishes them once it is back", async () => {
    await b.prisma.outboxEvent.create({ data: { id: uuidv7(), aggregate: "sale", eventType: "sale.accepted", payload: { saleId: "x" } } });
    const dead = new OutboxRelay(b.prisma, "redis://localhost:1", QUEUE);
    try {
      expect(await dead.drain()).toBe(0);
      expect(await b.prisma.outboxEvent.count({ where: { publishedAt: null } })).toBe(1);
    } finally { await dead.close(); }
    const live = new OutboxRelay(b.prisma, REDIS, QUEUE);
    try { expect(await live.drain()).toBe(1); } finally { await live.close(); }
  });
});

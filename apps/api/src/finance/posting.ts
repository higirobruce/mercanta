import type { Prisma, PrismaClient } from "@prisma/client";
import { assertBalanced, uuidv7, type JournalDraft } from "@mercanta/domain";

type Db = Prisma.TransactionClient | PrismaClient;

export interface PostingContext { tenantId: string; companyId: string; branchId: string }

/**
 * Writes a balanced journal entry. Idempotent per (sourceType, sourceId, postingType): a second post throws a unique violation (P2002),
 * which aborts the enclosing transaction exactly like a duplicate sale. The database re-checks balance at commit (deferred trigger).
 */
export async function postJournal(db: Db, ctx: PostingContext, draft: JournalDraft, source: { type: string; id: string }, postedAt: Date): Promise<string> {
  assertBalanced(draft);
  const id = uuidv7();
  await db.journalEntry.create({
    data: {
      id, tenantId: ctx.tenantId, companyId: ctx.companyId, branchId: ctx.branchId, postingType: draft.postingType, sourceType: source.type, sourceId: source.id, postedAt,
      lines: { create: draft.lines.map((l, i) => ({ id: uuidv7(), lineNo: i + 1, accountCode: l.account, debit: l.debit, credit: l.credit })) },
    },
  });
  return id;
}

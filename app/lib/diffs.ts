// マージとリリースのチケットの「差分」のタブと、承認者が AI に尋ねるときの材料（R-53）。
// マージは系列ごとに main の先頭から入れるコミットまで、リリースは前のリリースから出すコミットまでの差分を、公開の API で読む。
import { compareDiff, type DiffFile } from './github.ts';
import type { MergeTicket, Ticket } from './model.ts';

export interface TicketDiff {
  label: string;
  base: string;
  head: string;
  files: DiffFile[];
  truncated: boolean;
}

export async function ticketDiffs(repo: string, t: Ticket, tickets: Ticket[], maxChars = 60_000): Promise<TicketDiff[]> {
  if (t.type === 'merge') {
    const per = Math.floor(maxChars / Math.max(1, t.content.series.length));
    return Promise.all(t.content.series.map(async (s) => ({ label: `系列 ${s}`, ...(await compareDiff(repo, t.content.base, t.content.heads[s], per)) })));
  }
  if (t.type === 'release') {
    const m = tickets.find((x): x is MergeTicket => x.type === 'merge' && x.id === t.content.mergeId);
    const base = t.content.since ?? m?.merge?.mainBefore ?? m?.content.base;
    if (!base) return [];
    return [{ label: t.content.since ? '前のリリースから' : 'マージの前の main から', ...(await compareDiff(repo, base, t.content.commit, maxChars)) }];
  }
  return [];
}

/** AI に渡す文にする。 */
export function diffText(ds: TicketDiff[]): string {
  return ds.map((d) => [`### ${d.label}（${d.base.slice(0, 12)}...${d.head.slice(0, 12)}）`,
    ...d.files.map((f) => `#### ${f.filename}（${f.status}、+${f.additions} -${f.deletions}）\n\`\`\`diff\n${f.patch}\n\`\`\``),
    d.truncated ? '（長いので一部を切った）' : ''].join('\n')).join('\n\n');
}

// チケットの下書きの組み立てと、提出の前の確かめ、「あなたの番」。記録の読み書きは呼び出し側が渡す（単体の試験で模す）。
//   変更: 会話の AI が下書きし、開発者が起票の署名をした版だけが作業の対象になる（判断 28）。
//   作業: 開発者が束ね方を決めると、アプリの API が計画の空いた作業チケットを作り、計画は AI の仕事が下書きする（判断 25）。
//         開発者が白紙から書く入口はない。
//   マージとリリース: 段階 4 では、システムが採用の記録から文書を組み立てる（AI の下書きは段階 5）。
import { PlanRejected, unansweredChecks } from './plan.ts';
import type { Bundle, ChangeTicket, MergeItem, MergeTicket, ReleaseTicket, Series, Ticket, WorkTicket } from './model.ts';

export interface DraftDeps {
  listTickets(): Promise<Ticket[]>;
  getSeries(id: string): Promise<Series | undefined>;
  putSeries(s: Series): Promise<void>;
  mainHead(): Promise<string>;
  nextTicketId(type: Ticket['type']): Promise<string>;
  now(): string;
}

/** 作業チケットが動いている（捨てた・失敗した以外）か。 */
const live = (w: WorkTicket) => w.state !== 'failed';

/** 未着手の変更チケット: 起票した版があり、動いている作業チケットに入っていないもの（決まり H の「未着手」）。下書きは入らない（R-104）。 */
export function openChanges(tickets: Ticket[]): ChangeTicket[] {
  const taken = new Set(tickets.filter((t): t is WorkTicket => t.type === 'work' && live(t)).flatMap((w) => w.content.changeIds));
  return tickets.filter((t): t is ChangeTicket => t.type === 'change' && t.state === 'open' && !!t.filed && !taken.has(t.id));
}

/** 作業チケットができたときに取り下げる案: その変更チケットを 1 つでも含む、出ている案（R-100）。 */
export function bundlesToWithdraw(bundles: Bundle[], changeIds: readonly string[]): Bundle[] {
  const ids = new Set(changeIds);
  return bundles.filter((b) => b.status === 'active' && b.changeIds.some((c) => ids.has(c)));
}

/**
 * 作業チケットを下書きする。まとめる変更チケットは、起票していて未着手でなければならない。
 * 作業チケットは、変更チケットの起票した版を指す（R-105）。計画は空で、計画の仕事が書く。
 * 系列は、最初の変更チケットごとに 1 つ。最後の採用が、次の作業の出発のコミットになる。
 */
export async function draftWork(deps: DraftDeps, input: { user: string; changeIds: unknown; title?: unknown }): Promise<WorkTicket> {
  const ids = Array.isArray(input.changeIds) ? [...new Set(input.changeIds.map(String))] : [];
  if (!ids.length || ids.length > 5) throw new PlanRejected('まとめる変更チケットは 1〜5 件');
  const tickets = await deps.listTickets();
  const open = new Map(openChanges(tickets).map((c) => [c.id, c]));
  for (const id of ids) {
    const c = tickets.find((t) => t.type === 'change' && t.id === id) as ChangeTicket | undefined;
    if (c && !c.filed) throw new PlanRejected(`変更チケット ${id} は、まだ起票していない`);
    if (!open.has(id)) throw new PlanRejected(`変更チケット ${id} は未着手でない`);
  }
  const changes = ids.map((id) => {
    const f = open.get(id)!.filed!;
    return { id, version: f.version, contentHash: f.contentHash };
  });
  const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 200) : `作業: ${ids.map((id) => open.get(id)!.title).join('、')}`.slice(0, 200);

  const seriesId = ids[0].toLowerCase();
  let series = await deps.getSeries(seriesId);
  if (!series) {
    const head = await deps.mainHead();
    series = { id: seriesId, branch: `gekko/${seriesId}/series`, base: head, lastAdopted: head };
    await deps.putSeries(series);
  }
  const at = deps.now();
  return {
    id: await deps.nextTicketId('work'), type: 'work', state: 'draft', title,
    createdBy: input.user, createdAt: at, updatedAt: at,
    content: { changeIds: ids, changes, series: series.id, startCommit: series.lastAdopted, plan: null, checks: [] },
  };
}

/** 系列に入った作業を、head から merged（前にマージしたコミット）か系列の出発点まで、新しい順に辿る。 */
function worksInSeries(tickets: Ticket[], series: Series, head: string, merged: string | undefined): WorkTicket[] {
  const out: WorkTicket[] = [];
  let commit = head;
  while (commit !== series.base && commit !== merged) {
    const w = tickets.find((t): t is WorkTicket => t.type === 'work' && t.content.series === series.id && t.adoption?.commit === commit);
    if (!w || out.includes(w)) break;
    out.push(w);
    commit = w.content.startCommit;
  }
  return out.reverse();
}

/** 系列ごとに、前のマージで入れたコミット（終わったマージチケットの heads）。 */
function lastMerged(tickets: Ticket[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const t of tickets) if (t.type === 'merge' && t.state === 'done') for (const [s, c] of Object.entries(t.content.heads)) m.set(s, c);
  return m;
}

/** マージに入れられる系列: 採用があり、まだマージしていない採用がある系列。 */
export async function mergeableSeries(tickets: Ticket[], getSeries: DraftDeps['getSeries']): Promise<Series[]> {
  const ids = [...new Set(tickets.filter((t): t is WorkTicket => t.type === 'work' && t.state === 'adopted').map((w) => w.content.series))];
  const merged = lastMerged(tickets);
  const out: Series[] = [];
  for (const id of ids) {
    const s = await getSeries(id);
    if (s && s.lastAdopted !== s.base && s.lastAdopted !== merged.get(id)) out.push(s);
  }
  return out;
}

/** マージの内容: 系列ごとに、入れるコミットと、そこまでに採用した作業チケットと変更チケット。 */
export function mergeItems(tickets: Ticket[], series: Series[]): MergeItem[] {
  const merged = lastMerged(tickets);
  return series.map((s) => ({
    series: s.id, commit: s.lastAdopted,
    works: worksInSeries(tickets, s, s.lastAdopted, merged.get(s.id)).map((w) => ({ id: w.id, title: w.title, changeIds: w.content.changeIds })),
  }));
}

/** マージチケットを下書きする。マージしていない採用がある系列を、すべて入れる。 */
export async function draftMerge(deps: DraftDeps, user: string): Promise<MergeTicket> {
  const tickets = await deps.listTickets();
  if (tickets.some((t) => t.type === 'merge' && ['draft', 'submitted', 'approved'].includes(t.state))) throw new PlanRejected('終わっていないマージチケットがある');
  const series = await mergeableSeries(tickets, deps.getSeries);
  if (!series.length) throw new PlanRejected('マージしていない採用がない');
  const at = deps.now();
  return {
    id: await deps.nextTicketId('merge'), type: 'merge', state: 'draft', title: `マージ: ${series.map((s) => s.id).join('、')}`,
    createdBy: user, createdAt: at, updatedAt: at,
    content: { series: series.map((s) => s.id), heads: Object.fromEntries(series.map((s) => [s.id, s.lastAdopted])), base: await deps.mainHead(), items: mergeItems(tickets, series) },
  };
}

/** リリースチケットを下書きする。終わったマージの main の先頭を出す。リリースの要約は、前のリリースの後に終わったマージの内容を並べる。 */
export async function draftRelease(deps: DraftDeps, user: string, mergeId: unknown): Promise<ReleaseTicket> {
  const tickets = await deps.listTickets();
  const m = tickets.find((t): t is MergeTicket => t.type === 'merge' && t.id === String(mergeId ?? ''));
  if (!m || m.state !== 'done' || !m.merge) throw new PlanRejected('終わったマージチケットがない');
  if (tickets.some((t) => t.type === 'release' && ['draft', 'submitted', 'approved'].includes(t.state))) throw new PlanRejected('終わっていないリリースチケットがある');
  const releases = tickets.filter((t): t is ReleaseTicket => t.type === 'release' && t.state === 'done');
  const prev = releases.at(-1);
  // 前のリリースより後に終わったマージ（段階 4 は main を進めるのがマージだけなので、作った順で足りる）
  const merges = tickets.filter((t): t is MergeTicket => t.type === 'merge' && t.state === 'done' && (!prev || t.updatedAt > prev.updatedAt));
  const at = deps.now();
  return {
    id: await deps.nextTicketId('release'), type: 'release', state: 'draft', title: `リリース: ${m.id}`,
    createdBy: user, createdAt: at, updatedAt: at,
    content: { commit: m.merge.commit, mergeId: m.id, since: prev?.content.commit, items: merges.flatMap((x) => x.content.items ?? []) },
  };
}

/** 提出の前に満たすこと。満たさなければ理由を返す（R-18、決まり F）。 */
export function submitRefusal(t: Ticket): string | undefined {
  if (t.type === 'work') {
    if (!t.content.plan) return '計画の下書きがまだない';
    const n = unansweredChecks(t.content.checks);
    if (n) return `計画の確かめが ${n} 問残っている`;
  }
  if (t.type === 'release' && !t.content.reversible) return '「失敗時に戻せる」に答えていない';
  return undefined;
}

/** 「あなたの番」: その人が次に操作するチケットなら、何をする番かを返す。 */
export function yourTurn(t: Ticket, user: string, groups: readonly string[]): string | undefined {
  const has = (...g: string[]) => g.some((x) => groups.includes(x));
  if (t.state === 'draft' && t.createdBy === user) {
    if (t.type === 'change' && has('developer')) return '下書きを詰めて起票する';
    if (t.type === 'work' && has('developer')) return !t.content.plan ? '計画の下書きを待つ' : unansweredChecks(t.content.checks) ? '計画を確かめる' : '提出する';
    if (t.type === 'merge' && has('developer', 'librarian')) return '提出する';
    if (t.type === 'release' && has('developer', 'librarian')) return t.content.reversible ? '提出する' : '「失敗時に戻せる」に答える';
  }
  if (t.state === 'submitted' && has('approver') && t.submittedBy !== user) return '承認する';
  if (t.type === 'work' && t.state === 'review' && t.createdBy === user && has('developer')) return '採用する';
  return undefined;
}

/** 変更チケットの状態（決まり H、R-69）。保存した state でなく、作業、マージ、リリースのチケットから求める。 */
export interface ChangeStatus {
  state: 'open' | 'progress' | 'done';
  /** 画面の表示。例: 「未着手（案 2 件）」「進行中（リリース待ち、次は alice）」「完了」 */
  label: string;
  stage?: '計画中' | '承認待ち' | '作業中' | 'レビュー待ち' | 'マージ待ち' | 'リリース待ち';
  next?: string;
}

const WORK_STAGE: Partial<Record<WorkTicket['state'], NonNullable<ChangeStatus['stage']>>> = {
  draft: '計画中', submitted: '承認待ち', approved: '作業中', review: 'レビュー待ち', adopting: 'レビュー待ち',
};
const STAGE_ORDER = ['計画中', '承認待ち', '作業中', 'レビュー待ち', 'マージ待ち', 'リリース待ち'] as const;

/**
 * 起票した変更チケットの状態を求める。失敗した（捨てた）作業チケットは数えない。
 * 入っている作業のうち、いちばん手前の段階を出す。採用した結果がすべて終わったリリースに入っていれば完了。
 */
export function changeStatus(change: ChangeTicket, tickets: Ticket[], bundles: Bundle[]): ChangeStatus {
  const works = tickets.filter((t): t is WorkTicket => t.type === 'work' && live(t) && t.content.changeIds.includes(change.id));
  if (!works.length) {
    const n = bundles.filter((b) => b.status === 'active' && b.changeIds.includes(change.id)).length;
    return { state: 'open', label: n ? `未着手（案 ${n} 件）` : '未着手' };
  }
  const inDone = (type: 'merge' | 'release', workId: string) =>
    tickets.some((t) => t.type === type && t.state === 'done' && t.content.items.some((i) => i.works.some((w) => w.id === workId)));
  // 段階を進めている途中のマージかリリースのチケット（次に動く人を決める）
  const pending = (type: 'merge' | 'release', workId: string) =>
    tickets.find((t): t is MergeTicket | ReleaseTicket => t.type === type && !['done', 'failed'].includes(t.state) && t.content.items.some((i) => i.works.some((w) => w.id === workId)));
  const each = works.map((w): { stage: NonNullable<ChangeStatus['stage']>; next: string } | null => {
    if (w.state !== 'adopted') {
      const stage = WORK_STAGE[w.state] ?? '作業中';
      return { stage, next: stage === '承認待ち' ? '承認者' : stage === '作業中' || w.state === 'adopting' ? 'システム' : w.createdBy };
    }
    if (inDone('release', w.id)) return null;
    const type = inDone('merge', w.id) ? 'release' : 'merge';
    const p = pending(type, w.id);
    const next = !p || p.state === 'draft' ? (p?.createdBy ?? w.createdBy) : p.state === 'submitted' ? '承認者' : 'システム';
    return { stage: type === 'merge' ? 'マージ待ち' : 'リリース待ち', next };
  });
  const left = each.filter((x) => x !== null);
  if (!left.length) return { state: 'done', label: '完了' };
  const first = left.sort((a, b) => STAGE_ORDER.indexOf(a.stage) - STAGE_ORDER.indexOf(b.stage))[0];
  const count = works.length > 1 ? `、${works.length} 件中 ${works.length - left.length} 件済み` : '';
  return { state: 'progress', label: `進行中（${first.stage}、次は ${first.next}${count}）`, stage: first.stage, next: first.next };
}

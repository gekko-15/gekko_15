// 束ね方を決めたときの書き込み（設計書 5 節、判断 26）。3 つの道（案の採用、一覧で選ぶ、会話のカード）が、これを呼ぶ。
// 作業チケットの下書き（計画は空）を作り、その変更チケットを含む出ている案を取り下げる（R-100）。
// 続けて、計画の下書きの仕事を積む（判断 25）。仕事を起こせなくても、作業チケットは残り、人が画面から頼み直せる。
import { listBundles, nextTicketId, getSeries, listTickets, putBundle, putSeries, putTicket } from './store.ts';
import { publicGet } from './github.ts';
import { bundlesToWithdraw, draftWork } from './tickets.ts';
import { nowIso, type WorkTicket } from './model.ts';
import { enqueuePlanJob } from './jobs.ts';

export async function bundleIntoWork(input: { user: string; changeIds: unknown; title?: unknown; fromChat?: WorkTicket['fromChat'] }): Promise<WorkTicket> {
  const repo = process.env.REPO!;
  const t = await draftWork(
    { listTickets, getSeries, putSeries, nextTicketId, now: nowIso, mainHead: async () => (await publicGet(`/repos/${repo}/commits/main`)).sha },
    { user: input.user, changeIds: input.changeIds, title: input.title },
  );
  if (input.fromChat) t.fromChat = input.fromChat;
  await putTicket(t, 'new');
  const at = nowIso();
  for (const b of bundlesToWithdraw(await listBundles(), t.content.changeIds)) {
    await putBundle({ ...b, status: 'withdrawn', withdrawnReason: `作業チケット ${t.id} に束ねた`, endedAt: at });
  }
  try {
    await enqueuePlanJob(t.id, input.user);
  } catch (e) {
    console.log(JSON.stringify({ msg: 'plan job not started', ticket: t.id, error: (e as Error).name }));
  }
  return t;
}

// 作業の計画と、計画の確かめ（決まり A、B、R-18）。会話の AI が下書きし、開発者は確かめに答えるだけで提出する。
// 計画の決まった節（目的、目標、達成の基準、打ち切りの基準、手順）はシステムが読む。出発点は作業チケットの出発のコミットである。
// 自由な節（背景、危ないところなど）は notes に Markdown で書き、システムは読まない。
import type { WorkPlan, PlanCheck, PlanSection } from './model.ts';

export class PlanRejected extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'PlanRejected';
  }
}

/** システム全体の打ち切りの上限。計画はこれを超えられない（決まり B）。 */
export const CUTOFF_LIMITS = { maxTurns: 60, deadlineMinutes: 60 } as const;

export const SECTION_LABEL: Record<PlanSection, string> = {
  purpose: '目的', goal: '目標', done: '達成の基準', cutoff: '打ち切りの基準', steps: '手順',
};

const str = (v: unknown, what: string, max = 2000): string => {
  if (typeof v !== 'string' || !v.trim()) throw new PlanRejected(`${what}が空`);
  if (v.length > max) throw new PlanRejected(`${what}は ${max} 字まで`);
  return v.trim();
};

const list = (v: unknown, what: string): string[] => {
  if (!Array.isArray(v) || !v.length) throw new PlanRejected(`${what}が空`);
  if (v.length > 10) throw new PlanRejected(`${what}は 10 項目まで`);
  return v.map((x, i) => str(x, `${what}の ${i + 1} 項目め`, 500));
};

function cutoff(v: unknown): WorkPlan['cutoff'] {
  const c = v as { maxTurns?: unknown; deadlineMinutes?: unknown } | undefined;
  const maxTurns = Number(c?.maxTurns);
  const deadlineMinutes = Number(c?.deadlineMinutes);
  if (!Number.isInteger(maxTurns) || maxTurns < 1 || maxTurns > CUTOFF_LIMITS.maxTurns) throw new PlanRejected(`ターンの上限は 1〜${CUTOFF_LIMITS.maxTurns} の整数`);
  if (!Number.isInteger(deadlineMinutes) || deadlineMinutes < 1 || deadlineMinutes > CUTOFF_LIMITS.deadlineMinutes) throw new PlanRejected(`期限は 1〜${CUTOFF_LIMITS.deadlineMinutes} 分の整数`);
  return { maxTurns, deadlineMinutes };
}

/** 節ごとの値を確かめて返す。確かめの選択肢の値にも使う。 */
export function sectionValue(section: PlanSection, v: unknown): WorkPlan[PlanSection] {
  switch (section) {
    case 'purpose': return str(v, '目的', 500);
    case 'goal': return str(v, '目標', 500);
    case 'done': return list(v, '達成の基準');
    case 'steps': return list(v, '手順');
    case 'cutoff': return cutoff(v);
    default: throw new PlanRejected(`知らない節: ${String(section)}`);
  }
}

export function checkPlan(p: unknown): WorkPlan {
  const x = (p ?? {}) as Record<string, unknown>;
  return {
    purpose: sectionValue('purpose', x.purpose) as string,
    goal: sectionValue('goal', x.goal) as string,
    done: sectionValue('done', x.done) as string[],
    cutoff: sectionValue('cutoff', x.cutoff) as WorkPlan['cutoff'],
    steps: sectionValue('steps', x.steps) as string[],
    notes: typeof x.notes === 'string' ? x.notes.slice(0, 8000) : '',
  };
}

/** 選択肢の形（R-6）: 2 つ以上、推奨はちょうど 1 つ、すべてに理由がある。会話のカードと計画の確かめで共通に使う。 */
export function checkOptions<T extends { label?: unknown; reason?: unknown; recommended?: unknown }>(opts: unknown, max = 4): T[] {
  if (!Array.isArray(opts) || opts.length < 2) throw new PlanRejected('選択肢は 2 つ以上');
  if (opts.length > max) throw new PlanRejected(`選択肢は ${max} つまで`);
  for (const [i, o] of opts.entries()) {
    str(o?.label, `選択肢 ${i + 1} の名前`, 200);
    str(o?.reason, `選択肢 ${i + 1} の理由`, 500);
  }
  const rec = opts.filter((o) => o?.recommended === true).length;
  if (rec !== 1) throw new PlanRejected(`推奨はちょうど 1 つ（今は ${rec} つ）`);
  return opts as T[];
}

/** 計画の確かめを確かめる。2〜4 問で、各問は決まった節を 1 つ指し、選択肢の値はその節の形に合う。 */
export function checkChecks(v: unknown): PlanCheck[] {
  if (!Array.isArray(v) || v.length < 2 || v.length > 4) throw new PlanRejected('確かめは 2〜4 問');
  return v.map((c, i) => {
    const section = c?.section as PlanSection;
    if (!(section in SECTION_LABEL)) throw new PlanRejected(`確かめ ${i + 1} の節が、決まった節でない`);
    const options = checkOptions<{ label: string; reason: string; recommended?: boolean; value: unknown }>(c?.options).map((o) => ({
      label: String(o.label).trim(), reason: String(o.reason).trim(), recommended: o.recommended === true, value: sectionValue(section, o.value),
    }));
    return { section, question: str(c?.question, `確かめ ${i + 1} の問い`, 500), options };
  });
}

/** 計画の下書きと確かめの組を確かめる。推奨の選択肢の値は、計画のその節と同じでなければならない（推奨を選べば計画が変わらない）。 */
export function checkDraft(planIn: unknown, checksIn: unknown): { plan: WorkPlan; checks: PlanCheck[] } {
  const plan = checkPlan(planIn);
  const checks = checkChecks(checksIn);
  for (const [i, c] of checks.entries()) {
    const rec = c.options.find((o) => o.recommended)!;
    if (JSON.stringify(rec.value) !== JSON.stringify(plan[c.section])) throw new PlanRejected(`確かめ ${i + 1} の推奨の値が、計画の ${SECTION_LABEL[c.section]} と違う`);
  }
  return { plan, checks };
}

/** 確かめに答える。選んだ選択肢の値で節を書き換え、答えを残す。答え直しは受けない。 */
export function answerCheck(plan: WorkPlan, checks: PlanCheck[], index: number, option: number, by: string, at: string): { plan: WorkPlan; checks: PlanCheck[] } {
  const c = checks[index];
  if (!c) throw new PlanRejected(`確かめ ${index + 1} がない`);
  if (c.answer) throw new PlanRejected(`確かめ ${index + 1} には答えてある`);
  // 確かめは上から順に答える（モックの計画の会話と同じ）
  const first = checks.findIndex((x) => !x.answer);
  if (first !== index) throw new PlanRejected(`先に確かめ ${first + 1} に答える`);
  const o = c.options[option];
  if (!o) throw new PlanRejected(`確かめ ${index + 1} に選択肢 ${option + 1} がない`);
  const next = { ...plan, [c.section]: o.value } as WorkPlan;
  const nextChecks = checks.map((x, i) => (i === index ? { ...x, answer: { option, by, at } } : x));
  return { plan: next, checks: nextChecks };
}

export const unansweredChecks = (checks: PlanCheck[] | undefined): number => (checks ?? []).filter((c) => !c.answer).length;

/** 計画を、作業のエージェントに渡す文にする。決まった節だけを見出しにし、自由な節は後ろに付ける。 */
export function planText(plan: WorkPlan, startCommit: string): string {
  return [
    `## 目的\n${plan.purpose}`,
    `## 目標\n${plan.goal}`,
    `## 達成の基準\n${plan.done.map((d) => `- ${d}`).join('\n')}`,
    `## 打ち切りの基準\n- ターン ${plan.cutoff.maxTurns} 回\n- 期限 ${plan.cutoff.deadlineMinutes} 分`,
    `## 手順\n${plan.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}`,
    `## 出発点\n${startCommit}`,
    plan.notes ? `## 説明（システムは読まない）\n${plan.notes}` : '',
  ].filter(Boolean).join('\n\n');
}

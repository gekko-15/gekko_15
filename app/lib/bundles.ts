// 束ね方の案の確かめ（判断 26、R-96〜R-100）。報告のエージェントが put_bundles で書く前に、AI の外で確かめる。
//   - 出ている案は 5 つまで（足した後の数で数える）
//   - 案の変更チケットは 1〜5 件で、起票した未着手のものだけ（R-104）
//   - 案には観点、ほかの案との違い、理由がある（R-99）
//   - 直す案（replaces）と取り下げる案は、出ている案だけ。直した前の案は、理由つきで取り下げる（R-98）
import { createHash } from 'node:crypto';
import type { Bundle, ChangeTicket } from './model.ts';
import { PlanRejected } from './plan.ts';

export const MAX_ACTIVE_BUNDLES = 5;

export interface BundleInput {
  viewpoint: string;
  difference: string;
  changeIds: string[];
  reason: string;
  replaces?: string;
}

const text = (v: unknown, what: string, max = 500) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) throw new PlanRejected(`${what}が空`);
  return s.slice(0, max);
};

/** 足す案、取り下げる案を確かめ、取り下げる案の ID と理由、足す案を返す。 */
export function checkBundles(
  active: readonly Bundle[],
  openIds: ReadonlySet<string>,
  input: { add?: unknown; withdraw?: unknown },
): { add: BundleInput[]; withdraw: { id: string; reason: string }[] } {
  const activeIds = new Set(active.filter((b) => b.status === 'active').map((b) => b.id));
  const withdraw = (Array.isArray(input.withdraw) ? input.withdraw : []).map((w, i) => {
    const id = String(w?.id ?? '');
    if (!activeIds.has(id)) throw new PlanRejected(`取り下げる案 ${id || i + 1} は、出ている案でない`);
    return { id, reason: text(w?.reason, `取り下げる案 ${id} の理由`) };
  });
  const add = (Array.isArray(input.add) ? input.add : []).map((b, i): BundleInput => {
    const name = `案 ${i + 1}`;
    const ids = Array.isArray(b?.changeIds) ? [...new Set(b.changeIds.map(String))] as string[] : [];
    if (!ids.length || ids.length > 5) throw new PlanRejected(`${name}の変更チケットは 1〜5 件`);
    const bad = ids.filter((id) => !openIds.has(id));
    if (bad.length) throw new PlanRejected(`${name}の ${bad.join('、')} は、起票した未着手の変更チケットでない`);
    const replaces = b?.replaces === undefined || b?.replaces === null || b?.replaces === '' ? undefined : String(b.replaces);
    if (replaces && !activeIds.has(replaces)) throw new PlanRejected(`${name}が直す案 ${replaces} は、出ている案でない`);
    return { viewpoint: text(b?.viewpoint, `${name}の観点`), difference: text(b?.difference, `${name}のほかの案との違い`), changeIds: ids, reason: text(b?.reason, `${name}の理由`), replaces };
  });
  const gone = new Set([...withdraw.map((w) => w.id), ...add.flatMap((b) => (b.replaces ? [b.replaces] : []))]);
  const after = [...activeIds].filter((id) => !gone.has(id)).length + add.length;
  if (after > MAX_ACTIVE_BUNDLES) throw new PlanRejected(`出ている案は ${MAX_ACTIVE_BUNDLES} つまで（書いた後に ${after} つになる）`);
  if (!add.length && !withdraw.length) throw new PlanRejected('足す案も取り下げる案もない（変えないなら、何も書かずに終える）');
  return { add, withdraw };
}

/** 束ね方の案の材料の指紋: 起票した未着手の変更チケットと、その版のハッシュ。前回と同じなら推論を呼ばない。 */
export function bundlesInputHash(open: readonly ChangeTicket[]): string {
  const rows = open.map((c) => `${c.id}@${c.filed?.contentHash ?? ''}`).sort();
  return createHash('sha256').update(rows.join('\n')).digest('hex');
}

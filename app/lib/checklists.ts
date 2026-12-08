// 署名ごとのチェックリスト（決まり F）。段階 4 では、通す流れの 8 つの署名の分だけを置く。
// 全項目に「はい」がないと署名できない。答えは署名の対象に入る。
import type { SignatureKind, TicketType } from './signature.ts';

const LISTS: Record<string, string[]> = {
  'change:file': ['要求の 4 節を読み、この中身を作業の対象にしてよいと確かめた'],
  'work:submit': ['計画の各節と確かめの答えを読んだ', '出発のコミットを確かめた'],
  'work:approve': ['計画の範囲と打ち切りの基準を読んだ', 'エージェントのバージョンと出発のコミットの指示を読んだ'],
  'work:adopt': ['差分と作業の報告を読んだ', 'テストの結果を確かめた'],
  'merge:submit': ['マージに入れる系列を確かめた'],
  'merge:approve': ['マージに入れる差分を読んだ', 'テストの道具とテストのファイルの変更を確かめた'],
  'release:submit': ['リリースするコミットを確かめた'],
  'release:approve': ['リリースするコミットとマージの記録を読んだ', '失敗したときの戻し方を確かめた'],
};

export function checklistFor(type: TicketType, kind: SignatureKind): string[] | undefined {
  return LISTS[`${type}:${kind}`];
}

/** 署名ごとに要る役（Cognito のグループ）。提出と承認は別の人で、承認する人が提出した人と違うことは署名の判定で見る。 */
const ROLES: Record<string, string[]> = {
  'change:file': ['developer'],
  'work:submit': ['developer'],
  'work:approve': ['approver'],
  'work:adopt': ['developer'],
  'merge:submit': ['librarian', 'developer'],
  'merge:approve': ['approver'],
  'release:submit': ['librarian', 'developer'],
  'release:approve': ['approver'],
};

export function mayRoleSign(type: TicketType, kind: SignatureKind, groups: readonly string[]): boolean {
  return (ROLES[`${type}:${kind}`] ?? []).some((g) => groups.includes(g));
}

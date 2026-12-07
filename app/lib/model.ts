// 段階 4 のチケットと記録の形。画面の作り込みと分岐の流れは段階 5 に回すので、通す流れに要る項目だけを持つ。
import type { Answer, SignatureKind, TicketType } from './signature.ts';

export type TicketState =
  | 'open' // 変更チケット: 未着手
  | 'draft' // 作業、マージ、リリース: 下書き
  | 'submitted' // 提出の署名があり、承認を待つ
  | 'approved' // 承認の署名があり、流れが動いている
  | 'review' // 作業: 結果を置いて止まった、レビュー待ち
  | 'adopting' // 作業: 採用の署名の後、コミットを作っている
  | 'adopted' // 作業: 系列のブランチにコミットがある
  | 'done' // マージ、リリース: 流れが終わった
  | 'failed'; // 流れが失敗した

/** 作業の計画の 6 節（決まり B）。 */
export interface WorkPlan {
  goal: string;
  scope: string;
  done: string;
  limits: { maxTurns: number; deadlineMinutes: number };
  tests: string;
  rollback: string;
}

export interface TicketBase {
  id: string;
  type: TicketType;
  state: TicketState;
  title: string;
  createdBy: string;
  /** 代理で作ったときのエージェント（SPIFFE ID）。 */
  createdVia?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChangeTicket extends TicketBase {
  type: 'change';
  content: { title: string; request: string };
}

export interface WorkTicket extends TicketBase {
  type: 'work';
  content: { changeId: string; series: string; startCommit: string; plan: WorkPlan };
  approvalId?: string;
  bundle?: { key: string; sha256: string; buildId: string };
  result?: { diffKey: string; diffSha256: string; reportKey: string; at: string };
  adoption?: { commit: string; branch: string; buildId: string };
}

export interface MergeTicket extends TicketBase {
  type: 'merge';
  /** heads は系列ごとにマージに入れるコミット（下書きのときの最後の採用）。承認の署名がこれを固定する。 */
  content: { series: string[]; heads: Record<string, string>; base: string };
  approvalId?: string;
  merge?: { commit: string; branch: string; buildId: string; mainBefore: string };
}

export interface ReleaseTicket extends TicketBase {
  type: 'release';
  content: { commit: string; mergeId: string };
  approvalId?: string;
  release?: { buildId: string; runningVersion: string; at: string };
}

export type Ticket = ChangeTicket | WorkTicket | MergeTicket | ReleaseTicket;

/** 系列（作業のブランチ）。最後の採用が、次の作業の出発のコミットになる。 */
export interface Series {
  id: string;
  branch: string;
  base: string;
  lastAdopted: string;
}

/** 署名の索引。本体（署名、対象の文書、チェックリストの答え）は記録のバケットに中身のハッシュの名前で置く。 */
export interface SignatureIndex {
  ticketId: string;
  seq: number;
  kind: SignatureKind;
  signer: string;
  target: string;
  contentHash: string;
  answers: Record<string, Answer>;
  submissionTarget?: string;
  recordKey: string;
  documentKey: string;
  at: string;
}

/** ビルドの結果の索引（合否の根拠は CodeBuild のビルドの ID）。 */
export interface BuildIndex {
  ticketId: string;
  buildId: string;
  purpose: 'bundle' | 'test' | 'materialize' | 'merge-test' | 'deploy';
  status: string;
  resultKey?: string;
  at: string;
}

export const nowIso = () => new Date().toISOString();

// 段階 4 のチケットと記録の形。画面の作り込みと分岐の流れは段階 5 に回すので、通す流れに要る項目だけを持つ。
// 変更チケットは、AI が書く下書きから始まり、開発者の起票の署名で作業の対象になる（判断 28）。
import type { Answer, SignatureKind, TicketType } from './signature.ts';

export type TicketState =
  | 'open' // 変更チケット: 起票した。作業の対象になれる（状態の表示は決まり H で記録から求める）
  | 'draft' // 変更チケット: 起票の前の下書き。作業、マージ、リリース: 提出の前の下書き
  | 'submitted' // 提出の署名があり、承認を待つ
  | 'approved' // 承認の署名があり、流れが動いている
  | 'review' // 作業: 結果を置いて止まった、レビュー待ち
  | 'adopting' // 作業: 採用の署名の後、コミットを作っている
  | 'adopted' // 作業: 系列のブランチにコミットがある
  | 'done' // マージ、リリース: 流れが終わった
  | 'failed'; // 流れが失敗した

/** 作業の計画（決まり B）。決まった節はシステムが読む。出発点は作業チケットの出発のコミット。notes は自由な節で、システムは読まない。 */
export interface WorkPlan {
  purpose: string;
  goal: string;
  done: string[];
  cutoff: { maxTurns: number; deadlineMinutes: number };
  steps: string[];
  notes: string;
}

export type PlanSection = 'purpose' | 'goal' | 'done' | 'cutoff' | 'steps';

/** 選択肢（R-6）。推奨はちょうど 1 つ、どれにも理由がある。 */
export interface Choice {
  label: string;
  reason: string;
  recommended: boolean;
}

/** 計画の確かめ（R-18）。AI が下書きと一緒に作り、開発者が答える。選んだ選択肢の value で節を書き換える。 */
export interface PlanCheck {
  section: PlanSection;
  question: string;
  options: (Choice & { value: WorkPlan[PlanSection] })[];
  answer?: { option: number; by: string; at: string };
}

export interface TicketBase {
  id: string;
  type: TicketType;
  state: TicketState;
  title: string;
  createdBy: string;
  /** 代理で作ったときのエージェント（SPIFFE ID）。 */
  createdVia?: string;
  /** 提出の署名をした人（「あなたの番」で、提出した本人に承認の番を出さないため） */
  submittedBy?: string;
  createdAt: string;
  updatedAt: string;
  /** 流れが失敗したときの理由。止まったビルドがあれば、その ID。 */
  failure?: { reason: string; buildId?: string; at: string };
}

/** 変更チケットの要求の文書の 4 節（R-4）と、きっかけの発言。 */
export interface ChangeContent {
  title: string;
  what: string;
  background: string;
  excerpt: string;
  acceptance: string;
  /** きっかけの発言。seq は会話の中の通し番号（まとめの根拠に使う）。 */
  trigger: { user: string; messageId: string; seq?: number };
}

/** 起票した版。起票の署名の対象は、この版の中身のハッシュである（判断 28）。 */
export interface FiledVersion {
  version: number;
  contentHash: string;
  /** 記録のバケットに置いた、起票した中身の本体。 */
  documentKey: string;
  signer: string;
  at: string;
}

export interface ChangeTicket extends TicketBase {
  type: 'change';
  /** 今の下書き。起票した後も、次の版の下書きとして書き直せる。作業の対象は filed の版だけである。 */
  content: ChangeContent;
  /** 最後に起票した版。なければ、まだ起票していない。 */
  filed?: FiledVersion;
}

/** 作業チケットが指す、変更チケットの起票した版。作業の提出の署名の対象に入る（R-105）。 */
export interface ChangeRef {
  id: string;
  version: number;
  contentHash: string;
}

export interface WorkTicket extends TicketBase {
  type: 'work';
  /** changes と checks も中身に入れ、提出の署名の対象にする。plan は、計画の仕事（AI の仕事）が書くまで null である。 */
  content: { changeIds: string[]; changes: ChangeRef[]; series: string; startCommit: string; plan: WorkPlan | null; checks: PlanCheck[] };
  approvalId?: string;
  /** 会話のカードで束ねたとき、その答えの発言（まとめの「決まったこと」の根拠。署名の対象の外）。 */
  fromChat?: { topic: string; seq: number };
  bundle?: { key: string; sha256: string; buildId: string };
  result?: { diffKey: string; diffSha256: string; reportKey: string; at: string };
  adoption?: { commit: string; branch: string; buildId: string };
}

export interface MergeTicket extends TicketBase {
  type: 'merge';
  /** heads は系列ごとにマージに入れるコミット（下書きのときの最後の採用）。承認の署名がこれを固定する。 */
  /** items は「マージの内容」。系列ごとの採用した作業と変更チケット（システムが採用の記録から組み立てる）。 */
  content: { series: string[]; heads: Record<string, string>; base: string; items: MergeItem[] };
  approvalId?: string;
  merge?: { commit: string; branch: string; buildId: string; mainBefore: string };
}

export interface ReleaseTicket extends TicketBase {
  type: 'release';
  /** since は前のリリースのコミット（初めてなら undefined）。reversible は「失敗時に戻せる」（決まり F。提出の前に答える）。 */
  content: { commit: string; mergeId: string; since?: string; items: MergeItem[]; reversible?: 'yes' | 'no' };
  approvalId?: string;
  release?: { buildId: string; runningVersion: string; at: string };
}

/** マージとリリースの文書の 1 行: 系列に入った作業チケットと、その変更チケット。 */
export interface MergeItem {
  series: string;
  commit: string;
  works: { id: string; title: string; changeIds: string[] }[];
}

export type Ticket = ChangeTicket | WorkTicket | MergeTicket | ReleaseTicket;

/** AI の仕事（判断 25）。仕事の ID は種類、対象、きっかけから作り、条件つきの書き込みで 1 度だけ積む。 */
export type JobKind = 'plan' | 'bundles';
export type JobStatus = 'requested' | 'running' | 'done' | 'failed';
export interface AiJob {
  id: string;
  kind: JobKind;
  /** 対象: 計画なら作業チケット、束ね方の案なら 'repo'。 */
  target: string;
  /** きっかけ（例: 'work-drafted'、'requested'）。 */
  trigger: string;
  requester: string;
  status: JobStatus;
  error?: string;
  /** 材料の指紋（束ね方の案: 起票した版の並び）。前回と同じなら推論を呼ばない。 */
  inputHash?: string;
  /** MCP サーバーが、仕事の書き込みを受けた時刻。済んだかは、AI の申告でなく、これで決める（決まり B）。 */
  outputAt?: string;
  /** 推論を呼ばずに済んだときの理由。 */
  note?: string;
  at: string;
  startedAt?: string;
  endedAt?: string;
}

/** 束ね方の案（判断 26）。取り下げても消さず、理由を残す。 */
export interface Bundle {
  id: string;
  /** 観点と、ほかの案との違い（R-99）。 */
  viewpoint: string;
  difference: string;
  changeIds: string[];
  reason: string;
  status: 'active' | 'withdrawn' | 'adopted';
  /** 前の案を直したときの、その案の ID（R-98）。 */
  replaces?: string;
  job: string;
  withdrawnReason?: string;
  /** 採用して作った作業チケット。 */
  adoptedAs?: string;
  at: string;
  endedAt?: string;
}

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

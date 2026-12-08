// 監査: 動いているバージョンから、リリース、マージ、採用、作業、変更チケットの起票まで逆に辿り、
// 各ステップの署名とハッシュをその場で確かめ直す（R-66、R-67、判断 17）。
// 記録の読み方は AuditSource に分け、手元のスクリプトは DynamoDB と S3、試験は手元の配列から読む。
import type { JsonWebKey } from 'node:crypto';
import { canonicalJson, contentHash, sha256Hex } from './hash.ts';
import { checklistFor } from './checklists.ts';
import { challengeOf, signingTarget, verifyAssertion, type SignatureKind, type SignatureRecord } from './signature.ts';
import type { ChangeRef, ChangeTicket, MergeTicket, ReleaseTicket, Series, SignatureIndex, Ticket, WorkTicket } from './model.ts';

export interface AuditSource {
  rpId: string;
  origin: string;
  listTickets(): Promise<Ticket[]>;
  listSignatures(ticketId: string): Promise<SignatureIndex[]>;
  getSeries(id: string): Promise<Series | undefined>;
  getPasskey(user: string, credentialId: string): Promise<JsonWebKey | undefined>;
  /** 記録のバケットの本体。なければ undefined。 */
  getRecord(key: string): Promise<string | undefined>;
}

export interface SignatureCheck {
  seq: number;
  kind: SignatureKind;
  signer: string;
  at: string;
  problems: string[];
}

export interface AuditStep {
  ticketId: string;
  type: Ticket['type'];
  title: string;
  /** このステップと次のステップのつながり（例: マージのコミットがリリースのコミットと同じ）。 */
  link: string;
  signatures: SignatureCheck[];
  problems: string[];
  /** 変更チケットの下書きの出どころ（会話のエージェント）。作業の対象にしたのは、起票の署名をした人である。 */
  createdBy?: string;
  createdVia?: string;
}

export interface AuditReport {
  runningVersion: string;
  steps: AuditStep[];
  signatureCount: number;
  /** すべての食い違い。空なら、辿った範囲の署名とハッシュがすべて合う。 */
  problems: string[];
}

/** 本体のキー（`<接頭辞>/<sha256>.json`）の名前と中身のハッシュが合うかを確かめて、読む。 */
async function readHashed(src: AuditSource, key: string, problems: string[], what: string): Promise<any | undefined> {
  const text = await src.getRecord(key);
  if (text === undefined) {
    problems.push(`${what}の本体がない: ${key}`);
    return undefined;
  }
  const named = /\/([0-9a-f]{64})\.json$/.exec(key)?.[1];
  if (!named) problems.push(`${what}の名前が中身のハッシュの形でない: ${key}`);
  else if (sha256Hex(text) !== named) problems.push(`${what}の中身のハッシュが名前と合わない: ${key}`);
  try {
    return JSON.parse(text);
  } catch {
    problems.push(`${what}を読めない: ${key}`);
    return undefined;
  }
}

/** 署名 1 つを、索引、本体、対象の文書、passkey の署名、チェックリストの順で確かめ直す。 */
async function checkSignature(src: AuditSource, t: Ticket, idx: SignatureIndex, submit: SignatureIndex | undefined): Promise<{ check: SignatureCheck; record?: SignatureRecord }> {
  const problems: string[] = [];
  const check: SignatureCheck = { seq: idx.seq, kind: idx.kind, signer: idx.signer, at: idx.at, problems };
  const record = (await readHashed(src, idx.recordKey, problems, '署名の記録')) as (SignatureRecord & { documentKey?: string }) | undefined;
  if (!record) return { check };

  // 索引と本体の突き合わせ
  const same = (a: unknown, b: unknown) => canonicalJson(a ?? null) === canonicalJson(b ?? null);
  const pairs: [string, unknown, unknown][] = [
    ['チケット', idx.ticketId, record.ticketId], ['種類', idx.kind, record.kind], ['署名した人', idx.signer, record.signer],
    ['対象のハッシュ', idx.target, record.target], ['中身のハッシュ', idx.contentHash, record.contentHash],
    ['チェックリストの答え', idx.answers, record.answers], ['提出の署名の対象', idx.submissionTarget, record.submissionTarget],
    ['対象の文書のキー', idx.documentKey, record.documentKey],
  ];
  for (const [name, a, b] of pairs) if (!same(a, b)) problems.push(`索引と記録の${name}が合わない`);
  if (record.ticketId !== t.id || record.ticketType !== t.type) problems.push('記録が別のチケットのものである');

  // 対象の文書: 署名した中身のハッシュと合うか
  const doc = await readHashed(src, record.documentKey ?? idx.documentKey, problems, '対象の文書');
  if (doc && (doc.ticketId !== t.id || contentHash(doc.content) !== record.contentHash)) problems.push('対象の文書が、署名した中身のハッシュと合わない');

  // 署名の対象のハッシュを計算し直し、passkey の署名を確かめる
  const target = signingTarget({
    kind: record.kind, ticketId: record.ticketId, ticketType: record.ticketType,
    contentHash: record.contentHash, answers: record.answers, submissionTarget: record.submissionTarget,
  });
  if (target !== record.target) problems.push('署名の対象のハッシュを計算し直すと合わない');
  const jwk = await src.getPasskey(record.signer, record.credentialId);
  if (!jwk) problems.push('署名の passkey の公開鍵がない');
  else {
    const bad = verifyAssertion(record.assertion, { publicKey: jwk, challenge: challengeOf(target), origin: src.origin, rpId: src.rpId });
    if (bad) problems.push(`passkey の署名: ${bad}`);
  }

  // チェックリスト: 全項目に「はい」
  const items = checklistFor(t.type, record.kind) ?? [];
  const keys = Object.keys(record.answers ?? {});
  if (items.some((i) => record.answers?.[i] !== 'yes') || keys.length !== items.length) problems.push('チェックリストの答えが、全項目の「はい」でない');

  // 承認: 提出の署名につながり、提出した人と違う
  if (record.kind === 'approve') {
    if (!submit) problems.push('承認の前に提出の署名がない');
    else {
      if (record.submissionTarget !== submit.target) problems.push('承認が、直前の提出の署名につながっていない');
      if (submit.signer === record.signer) problems.push('提出した人が承認している');
      if (submit.contentHash !== record.contentHash) problems.push('提出の後に中身が変わってから承認している');
    }
  }
  return { check, record };
}

/** チケット 1 つの署名を確かめ、要る種類がそろい、今の中身が承認した中身と同じかを見る。 */
async function checkTicket(src: AuditSource, t: Ticket, link: string, need: SignatureKind[]): Promise<AuditStep> {
  const problems: string[] = [];
  const step: AuditStep = { ticketId: t.id, type: t.type, title: t.title, link, signatures: [], problems };
  const sigs = [...(await src.listSignatures(t.id))].sort((a, b) => a.seq - b.seq);
  let submit: SignatureIndex | undefined;
  let approved: SignatureRecord | undefined;
  for (const idx of sigs) {
    const { check, record } = await checkSignature(src, t, idx, submit);
    step.signatures.push(check);
    if (idx.kind === 'submit') submit = idx;
    if (idx.kind === 'approve' && record) approved = record;
  }
  for (const k of need) if (!sigs.some((s) => s.kind === k)) problems.push(`${k} の署名がない`);
  if (approved && contentHash(t.content) !== approved.contentHash) problems.push('今のチケットの中身が、承認した中身と違う');
  return step;
}

/** 動いているバージョンから辿る。 */
export async function audit(src: AuditSource, runningVersion: string): Promise<AuditReport> {
  const tickets = await src.listTickets();
  const steps: AuditStep[] = [];
  const top: string[] = [];
  const report = (): AuditReport => {
    const problems = [...top];
    for (const s of steps) {
      for (const p of s.problems) problems.push(`${s.ticketId}: ${p}`);
      for (const c of s.signatures) for (const p of c.problems) problems.push(`${s.ticketId} の ${c.kind} の署名（${c.seq}）: ${p}`);
    }
    return { runningVersion, steps, signatureCount: steps.reduce((n, s) => n + s.signatures.length, 0), problems };
  };

  // リリース: 動いているバージョンを出したもの
  const releases = tickets.filter((t): t is ReleaseTicket => t.type === 'release' && t.content.commit === runningVersion && t.state === 'done');
  const release = releases.at(-1);
  if (!release) {
    top.push(`動いているバージョン ${runningVersion} を出した、終わったリリースチケットがない`);
    return report();
  }
  const rs = await checkTicket(src, release, `リリースのコミットが動いているバージョンと同じ`, ['submit', 'approve']);
  if (release.release?.runningVersion !== runningVersion) rs.problems.push('リリースの記録の動いているバージョンが、今のものと違う');
  steps.push(rs);

  // マージ: リリースしたコミットを作ったもの
  const merge = tickets.find((t): t is MergeTicket => t.type === 'merge' && t.id === release.content.mergeId);
  if (!merge) {
    top.push(`リリース ${release.id} のマージチケット ${release.content.mergeId} がない`);
    return report();
  }
  const ms = await checkTicket(src, merge, 'マージで進めた main の先頭が、リリースのコミットと同じ', ['submit', 'approve']);
  if (merge.state !== 'done' || merge.merge?.commit !== release.content.commit) ms.problems.push('マージのコミットが、リリースのコミットと違う');
  steps.push(ms);

  // 系列ごとに、マージに入れた採用から、出発点まで作業を辿る
  const changes = new Map<string, { work: string; ref: ChangeRef }[]>();
  for (const seriesId of merge.content.series) {
    const head = merge.content.heads?.[seriesId];
    const series = await src.getSeries(seriesId);
    if (!head) {
      ms.problems.push(`系列 ${seriesId} の、マージに入れたコミットが記録にない`);
      continue;
    }
    if (!series) {
      ms.problems.push(`系列 ${seriesId} がない`);
      continue;
    }
    let commit = head;
    const seen = new Set<string>();
    while (commit !== series.base) {
      const work = tickets.find((t): t is WorkTicket => t.type === 'work' && t.content.series === seriesId && t.adoption?.commit === commit);
      if (!work || seen.has(work.id)) {
        ms.problems.push(`系列 ${seriesId} のコミット ${commit} を採用した作業チケットがない`);
        break;
      }
      seen.add(work.id);
      const ws = await checkTicket(src, work, `採用したコミットが、系列 ${seriesId} の ${commit === head ? 'マージに入れたもの' : '次の作業の出発のコミット'}と同じ`, ['submit', 'approve', 'adopt']);
      if (work.state !== 'adopted') ws.problems.push(`作業の状態が採用済みでない（${work.state}）`);
      steps.push(ws);
      const refs = work.content.changes ?? [];
      const ids = work.content.changeIds ?? [];
      if (ids.length !== refs.length || ids.some((id) => !refs.some((r) => r.id === id))) ws.problems.push('作業の変更チケットの並びと、起票した版の並びが合わない');
      for (const ref of refs) changes.set(ref.id, [...(changes.get(ref.id) ?? []), { work: work.id, ref }]);
      commit = work.content.startCommit;
    }
  }

  // 変更チケット: 作業が指す版を、起票の署名まで辿る（判断 28）。版 n は、n 番目の起票の署名である
  for (const [id, uses] of changes) {
    const c = tickets.find((t): t is ChangeTicket => t.type === 'change' && t.id === id);
    if (!c) {
      top.push(`変更チケット ${id} がない`);
      continue;
    }
    const cs = await checkTicket(src, c, `作業チケット ${uses.map((u) => u.work).join('、')} が指す起票の版`, ['file']);
    cs.createdBy = c.createdBy;
    cs.createdVia = c.createdVia;
    const files = [...(await src.listSignatures(c.id))].filter((x) => x.kind === 'file').sort((a, b) => a.seq - b.seq);
    for (const { work, ref } of uses) {
      const sig = files[ref.version - 1];
      if (!sig) cs.problems.push(`作業チケット ${work} が指す版 ${ref.version} の起票の署名がない`);
      else if (sig.contentHash !== ref.contentHash) cs.problems.push(`作業チケット ${work} が指す版 ${ref.version} のハッシュが、起票の署名の中身と合わない`);
    }
    steps.push(cs);
  }
  return report();
}

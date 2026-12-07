// GitHub への書き込み。2 つの Lambda に分け、それぞれ自分の App の鍵だけを読ませる（判断 12）。
//   writer: 採用したコミットを系列のブランチに作る。マージのブランチ（gekko/merge/*）にマージのコミットを作る
//   merger: テストしたマージのコミットへ、main を fast-forward で進める（事実 6-7）
// コミットの中身は CodeBuild のランナーが差分から作ったファイルの一覧で、AI はここに触れない。
import { appClient } from '../lib/github.ts';
import { assertNoInferenceToken } from '../lib/secret-guard.ts';
import { getObjectText, getSeries, getTicket, putRecord, putSeries, putTicket } from '../lib/store.ts';
import { readResult } from '../lib/builds.ts';
import { nowIso, type MergeTicket, type WorkTicket } from '../lib/model.ts';

const REPO = process.env.REPO!;
const R = `/repos/${REPO}`;

interface FileChange { path: string; mode: string; content?: string; deleted?: boolean }

/** 採用: 差分を当てたファイルの一覧から、系列の最後の採用を親にしたコミットを作り、系列のブランチを進める。 */
async function adopt(i: { ticketId: string; resultKey: string; buildId: string }) {
  const t = await getTicket<WorkTicket>(i.ticketId);
  if (!t || t.type !== 'work' || t.state !== 'adopting' || !t.result) throw new Error('採用する作業がない');
  const series = await getSeries(t.content.series);
  if (!series) throw new Error('系列がない');
  if (series.lastAdopted !== t.content.startCommit) throw new Error('系列の最後の採用が、作業の出発のコミットと違う');
  const r = await readResult(i.resultKey);
  if (!r?.passed || typeof r.filesKey !== 'string') throw new Error('差分からファイルを作れなかった');
  const files: FileChange[] = JSON.parse(await getObjectText('ARTIFACT_BUCKET', r.filesKey)).files;
  // コミットを作るサービスも、推論のトークンの形を含む書き込みを拒む（R-82）
  assertNoInferenceToken(files.map((f) => ({ path: f.path, content: f.content ? Buffer.from(f.content, 'base64').toString('utf8') : '' })));

  const gh = await appClient('writer', REPO);
  const parent = await gh.must('GET', `${R}/git/commits/${series.lastAdopted}`);
  const tree = await gh.must('POST', `${R}/git/trees`, {
    base_tree: parent.tree.sha,
    tree: await Promise.all(files.map(async (f) => f.deleted
      ? { path: f.path, mode: f.mode, type: 'blob', sha: null }
      : { path: f.path, mode: f.mode, type: 'blob', sha: (await gh.must('POST', `${R}/git/blobs`, { content: f.content, encoding: 'base64' })).sha })),
  });
  const message = `${t.title}\n\ngekko: 作業チケット ${t.id}、承認 ${t.approvalId}、差分 ${t.result.diffSha256}`;
  const commit = await gh.must('POST', `${R}/git/commits`, { message, tree: tree.sha, parents: [series.lastAdopted] });

  const ref = await gh.call('GET', `${R}/git/ref/heads/${series.branch}`);
  if (ref.status === 404) await gh.must('POST', `${R}/git/refs`, { ref: `refs/heads/${series.branch}`, sha: commit.sha });
  else await gh.must('PATCH', `${R}/git/refs/heads/${series.branch}`, { sha: commit.sha, force: false });

  series.lastAdopted = commit.sha;
  await putSeries(series);
  t.adoption = { commit: commit.sha, branch: series.branch, buildId: i.buildId };
  t.state = 'adopted';
  t.updatedAt = nowIso();
  await putTicket(t, 'adopting');
  await putRecord('RECORD_BUCKET', 'adoptions', { ticketId: t.id, commit: commit.sha, parent: parent.sha, branch: series.branch, diffSha256: t.result.diffSha256, buildId: i.buildId });
  return { commit: commit.sha, branch: series.branch };
}

/** マージの用意: main の先頭からマージのブランチを作り、系列のブランチを順にマージする。 */
async function prepareMerge(i: { ticketId: string }) {
  const t = await getTicket<MergeTicket>(i.ticketId);
  if (!t || t.type !== 'merge' || t.state !== 'approved') throw new Error('マージする承認済みのチケットがない');
  const gh = await appClient('writer', REPO);
  const main = (await gh.must('GET', `${R}/git/ref/heads/main`)).object.sha as string;
  if (main !== t.content.base) throw new Error('提出の後に main が進んだ。マージチケットを作り直す');
  const branch = `gekko/merge/${t.id.toLowerCase()}`;
  await gh.must('POST', `${R}/git/refs`, { ref: `refs/heads/${branch}`, sha: main });
  for (const id of t.content.series) {
    const s = await getSeries(id);
    if (!s) throw new Error(`系列 ${id} がない`);
    // 入れるのは承認で署名したコミット。下書きの後に採用が進んでいたら、マージチケットを作り直させる
    const adopted = t.content.heads[id];
    if (!adopted || s.lastAdopted !== adopted) throw new Error(`系列 ${id} の最後の採用が、承認したコミットと違う。マージチケットを作り直す`);
    const m = await gh.call('POST', `${R}/merges`, { base: branch, head: adopted, commit_message: `gekko: マージチケット ${t.id} に系列 ${id} を入れる` });
    if (m.status === 409) throw new Error(`系列 ${id} が衝突した`);
    if (m.status >= 300) throw new Error(`系列 ${id} をマージできない: ${m.status}`);
  }
  const head = (await gh.must('GET', `${R}/git/ref/heads/${branch}`)).object.sha as string;
  return { mergeCommit: head, branch, mainBefore: main };
}

/** main を進める: テストの間に main が変わっていたら、進めずに失敗にする。コミットは付け替えない。 */
async function advanceMain(i: { ticketId: string; mergeCommit: string; branch: string; mainBefore: string; buildId: string }) {
  const t = await getTicket<MergeTicket>(i.ticketId);
  if (!t || t.type !== 'merge' || t.state !== 'approved') throw new Error('マージする承認済みのチケットがない');
  const gh = await appClient('merger', REPO);
  const main = (await gh.must('GET', `${R}/git/ref/heads/main`)).object.sha as string;
  if (main !== i.mainBefore) throw new Error('テストの間に main が変わった');
  await gh.must('PATCH', `${R}/git/refs/heads/main`, { sha: i.mergeCommit, force: false });
  t.merge = { commit: i.mergeCommit, branch: i.branch, buildId: i.buildId, mainBefore: i.mainBefore };
  t.state = 'done';
  t.updatedAt = nowIso();
  await putTicket(t, 'approved');
  await putRecord('RECORD_BUCKET', 'merges', { ticketId: t.id, ...t.merge });
  return { main: i.mergeCommit };
}

export async function writer(i: { action: string; [k: string]: any }) {
  if (i.action === 'adopt') return adopt(i as any);
  if (i.action === 'prepareMerge') return prepareMerge(i as any);
  throw new Error(`知らない手順: ${i.action}`);
}

export async function merger(i: { action: string; [k: string]: any }) {
  if (i.action === 'advanceMain') return advanceMain(i as any);
  throw new Error(`知らない手順: ${i.action}`);
}

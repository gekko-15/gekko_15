// 監査のスクリプト（計画の 7 節）。動いているバージョンから、リリース、マージ、採用、作業、変更チケットの起票まで辿り、
// 各署名とハッシュを、記録のバケット（Object Lock）の本体と passkey の公開鍵で確かめ直す。読むだけで、何も書かない。
// 使い方（app/ で）: node scripts/audit.ts [--tamper-index] [コミット]
//   コミットを渡さなければ、sample-api の動いている API の GET /version に尋ねる（スタックの名前は SAMPLE_API_STACK、既定は sample-api）。
//   --tamper-index は、読んだ索引の最初の署名の中身のハッシュを、手元のメモリーの中だけで 1 文字変えて監査する。
//   記録は書き換えない。食い違いを見つけることを見せるためのもので、終了コード 1 で終わるのが正しい。
// 食い違いがあれば、終了コード 1 で終わる。
import { execFileSync } from 'node:child_process';
import { audit, type AuditSource } from '../lib/audit.ts';
import { getObjectText, getPasskey, getSeries, listSignatures, listTickets } from '../lib/store.ts';

const REGION = process.env.AWS_REGION ?? 'ap-northeast-1';
const outputs = (stack: string): Record<string, string> => {
  const r = JSON.parse(execFileSync('aws', ['cloudformation', 'describe-stacks', '--stack-name', stack, '--region', REGION, '--output', 'json'], { encoding: 'utf8' }));
  return Object.fromEntries((r.Stacks[0].Outputs ?? []).map((o: { OutputKey: string; OutputValue: string }) => [o.OutputKey, o.OutputValue]));
};

const core = outputs('Gekko15Core');
process.env.AWS_REGION = REGION;
process.env.TABLE_NAME = core.TableName;
process.env.RECORD_BUCKET = core.RecordBucket;

const args = process.argv.slice(2);
const tamper = args.includes('--tamper-index');
let commit = args.find((a) => !a.startsWith('--'));
if (!commit) {
  const url = outputs(process.env.SAMPLE_API_STACK ?? 'sample-api').ApiUrl;
  commit = (await (await fetch(`${url}/version`)).json()).commit;
  console.log(`動いているバージョン（${url}/version）: ${commit}`);
}
if (!/^[0-9a-f]{40}$/.test(commit ?? '')) {
  console.error('コミットの ID（40 桁の 16 進）を得られない');
  process.exit(2);
}

let tamperedOne: string | undefined;
/** 最初に読んだ署名の索引の、中身のハッシュの最後の 1 文字を変える（メモリーの中だけ）。 */
async function tampered(ticketId: string) {
  const list = await listSignatures(ticketId);
  if (!tamperedOne && list[0]) {
    const h = list[0].contentHash;
    list[0] = { ...list[0], contentHash: h.slice(0, -1) + (h.at(-1) === '0' ? '1' : '0') };
    tamperedOne = `${ticketId} の ${list[0].kind} の署名（${list[0].seq}）`;
  }
  return list;
}

const src: AuditSource = {
  rpId: new URL(core.AppOrigin).hostname,
  origin: core.AppOrigin,
  listTickets,
  listSignatures: tamper ? tampered : listSignatures,
  getSeries,
  // 過去の署名は、後で失効した passkey のものでも、記録の公開鍵で確かめ直す
  getPasskey: (user, credentialId) => getPasskey(user, credentialId, { includeRevoked: true }),
  getRecord: async (key) => {
    try {
      return await getObjectText('RECORD_BUCKET', key);
    } catch (e) {
      if ((e as Error).name === 'NoSuchKey') return undefined;
      throw e;
    }
  },
};

const r = await audit(src, commit!);
if (tamper) console.log(`索引を書き換えた（メモリーの中だけ）: ${tamperedOne ?? 'なし'}`);
for (const s of r.steps) {
  console.log(`\n${s.ticketId}（${s.type}）${s.title}`);
  console.log(`  つながり: ${s.link}`);
  if (s.type === 'change') console.log(`  下書き: ${s.createdBy}${s.createdVia ? `（代理: ${s.createdVia}）` : ''}`);
  for (const c of s.signatures) console.log(`  [${c.problems.length ? '食い違い' : '合う'}] ${c.seq}. ${c.kind}（${c.signer}、${c.at}）${c.problems.map((p) => `\n      - ${p}`).join('')}`);
  for (const p of s.problems) console.log(`  [食い違い] ${p}`);
}
console.log(`\n署名 ${r.signatureCount} 個、食い違い ${r.problems.length} 件`);
for (const p of r.problems) console.log(`  - ${p}`);
process.exit(r.problems.length ? 1 : 0);

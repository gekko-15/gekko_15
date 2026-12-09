// 段階 4c-2 の確かめ（U19）。中核とエージェントのスタックをデプロイした後に、持ち主が流す。
// チャットの返事が、箱の中の Claude Code から、Box、ランチャー、Runtime、チャットの Lambda、関数 URL を通って、
// 受け手まで断片を溜めずに届くかと、途中で閉じても返事が記録に置かれるかを測る。
//   1. 流れる: ツールを使わない頼みで、本文の断片が 10 個以上届き、最初と最後の断片が 2 秒以上離れ、最初の断片が終わりより 1 秒以上前に届く。
//      どこか 1 つの部品が溜めれば、断片は終わりにまとめて届く。受け手で測るので、Runtime から Lambda と、関数 URL から受け手の両方を見る
//   2. 閉じても残る: 2 つ目の頼みで、最初の断片が届いたら接続を切る。3 分以内に、その発言の返事が記録に置かれ（done）、
//      切るまでに届いた本文より長い
// 終わったら、確かめが alice の全体の会話に足した記録（発言、まとめ、送信中の印）を消す。前からあった記録は残す。
// 前からあったまとめは、確かめの発言で更新されることがある（3 ターンごと）。本線を通す前は、会話が空のときに流す。
// 画面の alice のトークンを貼る（scripts/paste-token.mjs）。トークンは、画面にもファイルにも出さない。
// 1 回の費用: 推論 2 回（サブスクリプション）と、Lambda と Runtime の数分。
// 使い方（app/ で）: node scripts/check-chat.mjs
import { execFileSync } from 'node:child_process';
import { askToken } from './paste-token.mjs';

const REGION = 'ap-northeast-1';
const aws = (...args) => JSON.parse(execFileSync('aws', [...args, '--region', REGION, '--output', 'json'], { encoding: 'utf8' }) || 'null');
const core = Object.fromEntries(aws('cloudformation', 'describe-stacks', '--stack-name', 'Gekko15Core').Stacks[0].Outputs.map((o) => [o.OutputKey, o.OutputValue]));
let failed = 0;
const check = (name, ok, got) => {
  if (!ok) failed++;
  console.log(`[${ok ? '合格' : '不合格'}] ${name}${got === undefined ? '' : `: ${JSON.stringify(got)}`}`);
};

// 確かめの前からある alice の会話の記録。終わったら、これ以外を消す
const convKeys = () => aws('dynamodb', 'query', '--table-name', core.TableName, '--key-condition-expression', 'pk = :p',
  '--expression-attribute-values', JSON.stringify({ ':p': { S: 'CONV#alice' } }), '--projection-expression', 'sk').Items.map((i) => i.sk.S);
const before = new Set(convKeys());

const token = await askToken('alice', core.PasskeyClientId);
const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

/** チャットに送り、届いた行に届いた時刻を付けて返す。stopAfterText なら、最初の本文で接続を切る。 */
async function send(message, stopAfterText = false) {
  const ac = new AbortController();
  const t0 = Date.now();
  const r = await fetch(core.ChatUrl, { method: 'POST', headers, body: JSON.stringify({ topic: 'conv', message }), signal: ac.signal });
  const events = [];
  if (!(r.headers.get('content-type') ?? '').includes('text/event-stream')) return { status: r.status, error: (await r.text()).slice(0, 200), events };
  const dec = new TextDecoder();
  let buf = '';
  try {
    for await (const c of r.body) {
      buf += dec.decode(c, { stream: true }).replace(/\r\n/g, '\n');
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const data = buf.slice(0, i).split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
        buf = buf.slice(i + 2);
        if (!data) continue;
        const e = JSON.parse(data);
        events.push({ ms: Date.now() - t0, type: e.type, text: e.text, name: e.name, id: e.message?.id, error: e.error });
        if (stopAfterText && e.type === 'text') {
          ac.abort();
          return { status: r.status, events };
        }
      }
    }
  } catch (e) {
    if (e.name !== 'AbortError') throw e;
  }
  return { status: r.status, events };
}

// 1. 流れる
const a = await send('確かめ（U19）。ツールを使わず、下書きも作らずに答えてください。貸し出しの規則を変えるときに気をつけることを 5 つ、それぞれ 2 文で書いてください。');
const texts = a.events.filter((e) => e.type === 'text');
const end = a.events.find((e) => e.type === 'done' || e.type === 'error');
const tools = a.events.filter((e) => e.type === 'tool_start').map((e) => e.name);
console.log(`  受け付け ${a.events.find((e) => e.type === 'accepted')?.ms ?? '-'} ms、最初の本文 ${texts[0]?.ms ?? '-'} ms、最後の本文 ${texts.at(-1)?.ms ?? '-'} ms、終わり ${end?.ms ?? '-'} ms（${end?.type ?? 'なし'}）、断片 ${texts.length} 個、ツール ${tools.join('、') || 'なし'}`);
check('返事が SSE で流れ、done で終わる', a.status === 200 && end?.type === 'done', { status: a.status, end: end?.type, error: end?.error ?? a.error });
check('本文の断片が 10 個以上届き、最初と最後が 2 秒以上離れる（どの部品も溜めていない）', texts.length >= 10 && texts.at(-1).ms - texts[0].ms >= 2000, { pieces: texts.length, spreadMs: texts.length ? texts.at(-1).ms - texts[0].ms : null });
check('最初の本文が、返事の終わりより 1 秒以上前に届く', texts.length > 0 && !!end && end.ms - texts[0].ms >= 1000, { firstMs: texts[0]?.ms, endMs: end?.ms });

// 2. 閉じても残る
const b = await send('確かめ（U19、途中で閉じる）。ツールを使わず、下書きも作らずに答えてください。返却が遅れたときの扱いを 4 文で説明してください。', true);
const accepted = b.events.find((e) => e.type === 'accepted');
const gotBeforeClose = b.events.filter((e) => e.type === 'text').map((e) => e.text).join('');
let msg;
const t0 = Date.now();
while (accepted && Date.now() - t0 < 180_000) {
  const conv = await (await fetch(`${core.ApiUrl}/api/conversation`, { headers })).json();
  msg = conv.messages?.find((m) => m.id === accepted.id);
  if (msg && msg.status !== 'pending') break;
  await new Promise((ok) => setTimeout(ok, 5000));
}
check('最初の本文で接続を切っても、返事が最後まで作られて記録に置かれる（R-108）', !!msg && msg.status === 'done' && (msg.reply ?? '').length > gotBeforeClose.length,
  { closedAfterMs: b.events.at(-1)?.ms, charsBeforeClose: gotBeforeClose.length, status: msg?.status, replyChars: msg?.reply?.length, waitedSec: Math.round((Date.now() - t0) / 1000) });

// 片付け: 確かめが足した記録だけを消す
const added = convKeys().filter((sk) => !before.has(sk));
for (const sk of added) {
  execFileSync('aws', ['dynamodb', 'delete-item', '--region', REGION, '--table-name', core.TableName, '--key', JSON.stringify({ pk: { S: 'CONV#alice' }, sk: { S: sk } })]);
}
console.log(`  片付け: alice の会話から、確かめが足した記録を ${added.length} 件消した`);

console.log(failed ? `\n不合格 ${failed} 件` : '\nすべて合格');
process.exit(failed ? 1 : 0);

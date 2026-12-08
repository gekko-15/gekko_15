// 本物のランチャーと agent.js を呼び、チャットの SSE と、まとめと、IdP の拒否を確かめる（L4）。
const call = async (payload, accept = 'text/event-stream') => {
  const t0 = Date.now();
  const res = await fetch('http://127.0.0.1:8080/invocations', { method: 'POST', headers: { 'content-type': 'application/json', accept }, body: JSON.stringify(payload) });
  const type = res.headers.get('content-type') ?? '';
  if (!type.includes('text/event-stream')) return { type, json: await res.json(), events: [] };
  const events = [];
  let buf = '';
  const dec = new TextDecoder();
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const data = buf.slice(0, i).split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
      buf = buf.slice(i + 2);
      if (data) events.push({ ms: Date.now() - t0, ...JSON.parse(data) });
    }
  }
  return { type, events };
};
let failed = 0;
const check = (name, ok, got) => { if (!ok) failed++; console.log(`[${ok ? '合格' : '不合格'}] ${name}${got === undefined ? '' : `: ${JSON.stringify(got)}`}`); };

const chat = await call({ mode: 'chat', humanToken: 'probe-human-token', scene: 'draft', ticket: 'C-1', prompt: '受け入れの目安を直して' });
for (const e of chat.events) console.log(`${String(e.ms).padStart(5)}ms ${e.type} ${e.text ?? e.name ?? e.error ?? (e.token ? JSON.stringify(e.token) : "")}`);
const kinds = chat.events.map((e) => e.type);
check('SSE で返り、最初は交換したトークンの主張（値は出さない）', chat.type.includes('text/event-stream') && kinds[0] === 'token' && chat.events[0].token.scope === 'ticket:read card draft:edit' && !JSON.stringify(chat.events).includes('probe-human-token'), chat.events[0]?.token);
check('行の変換: text、tool_start、tool_end、text、result の順', JSON.stringify(kinds.filter((k, i) => k !== kinds[i - 1])) === JSON.stringify(['token', 'text', 'tool_start', 'tool_end', 'text', 'result']), kinds);
check('ツールの名前が流れる', chat.events.find((e) => e.type === 'tool_start')?.name === 'mcp__gekko__update_draft');
check('場面の指示の節だけが渡り、MCP の設定が付く', chat.events.find((e) => e.type === 'text')?.text?.startsWith('[場面 draft、MCP あり]'), chat.events.find((e) => e.type === 'text')?.text);
const texts = chat.events.filter((e) => e.type === 'text');
check('断片が溜まらずに届く（最初と最後の本文が 2 秒以上離れる）', texts.at(-1).ms - texts[0].ms >= 2000, texts.map((e) => e.ms));

const sum = await call({ mode: 'summary', input: 'まとめ:\n新しい発言:\n4 人: 件数を見たい', schema: { type: 'object' } }, 'application/json');
check('まとめの mode が ops を返す', sum.json?.out?.ops?.[0]?.src?.[0] === 4, sum.json);

const bad = await call({ mode: 'chat', humanToken: 'x', scene: 'bogus', prompt: 'x' });
check('IdP が場面を拒むと、流さずに error を返す', !bad.type.includes('text/event-stream') && /知らない場面/.test(bad.json?.error ?? ''), bad.json);

const wrongMode = await call({ mode: 'conversation', message: 'x' }, 'application/json');
check('前の mode（conversation）は受けない', /mode conversation を受けない/.test(wrongMode.json?.error ?? ''), wrongMode.json);
console.log(failed ? `不合格 ${failed} 件` : 'すべて合格');
process.exit(failed ? 1 : 0);

// 8080 の /invocations を呼び、SSE の event が届いた時刻を、箱の中で送った時刻と並べて出す（L2、L3 の判定）。
const res = await fetch('http://127.0.0.1:8080/invocations', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'こんにちは' }),
});
console.log('status', res.status, res.headers.get('content-type'));
const rows = [];
let buf = '';
const dec = new TextDecoder();
for await (const chunk of res.body) {
  const at = Date.now();
  buf += dec.decode(chunk, { stream: true });
  let i;
  while ((i = buf.indexOf('\n\n')) >= 0) {
    const ev = buf.slice(0, i); buf = buf.slice(i + 2);
    const data = ev.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
    if (!data) continue;
    const j = JSON.parse(data);
    rows.push({ seq: j.seq ?? j.type, sentAt: j.sentAt, boxAt: j.boxAt, clientAt: at });
  }
}
const t0 = rows[0]?.sentAt ?? 0;
for (const r of rows) console.log(`${String(r.seq).padEnd(6)} sent ${r.sentAt - t0}ms  launcher ${r.boxAt - t0}ms  client ${r.clientAt - t0}ms`);
const texts = rows.filter((r) => typeof r.seq === 'number');
const first = texts[0], last = texts[texts.length - 1];
const l2 = first && last && last.boxAt - first.boxAt >= 2000;
const l3 = texts.length >= 2 && first && last && last.clientAt - first.clientAt >= 2000;
console.log(`L2（最初と最後の行が、ランチャーに 2 秒以上離れて届く）: ${l2 ? '合格' : '不合格'}`);
console.log(`L3（SSE の event が行ごとに、2 秒以上離れて届く。event ${texts.length} 件）: ${l3 ? '合格' : '不合格'}`);

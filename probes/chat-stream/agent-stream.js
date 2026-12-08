// 箱の中の偽のエージェント。推論を呼ばず、決まった間隔で行ごとの JSON を流す。
// Box の受け口（8090 → 8081）が、行を溜めずに通すかを確かめる（L2）。
import http from 'node:http';

const PORT = Number(process.env.PORT ?? 8081);
const LINES = 10;
const GAP_MS = 400;

http.createServer(async (rq, rs) => {
  if (rq.method === 'GET' && rq.url === '/ping') {
    rs.writeHead(200, { 'content-type': 'application/json' });
    rs.end(JSON.stringify({ status: 'Healthy' }));
    return;
  }
  if (rq.method === 'POST' && rq.url?.startsWith('/invocations')) {
    for await (const _ of rq) { /* 本文は読み捨てる */ }
    rs.writeHead(200, { 'content-type': 'application/x-ndjson' });
    for (let i = 0; i < LINES; i++) {
      rs.write(JSON.stringify({ type: 'text', seq: i, sentAt: Date.now() }) + '\n');
      await new Promise((r) => setTimeout(r, GAP_MS));
    }
    rs.end(JSON.stringify({ type: 'result', sentAt: Date.now() }) + '\n');
    return;
  }
  rs.writeHead(404);
  rs.end();
}).listen(PORT, '127.0.0.1', () => console.log(`chat-stream probe agent listening on ${PORT}`));

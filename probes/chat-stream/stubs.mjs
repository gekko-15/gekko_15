// 手元の STS と IdP の代わり（L4）。ランチャーの JWT-SVID の取得と、IdP での交換を受け、決まった値を返す。
// 本物の鍵も資格情報も使わない。IdP は、場面を受けたことと、知らない場面を拒むことを返す。
// 仕事の許可（urn:gekko:grant:job）は、plan: で始まる仕事だけを動いているとみなし、ほかは拒む。
import http from 'node:http';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const fakeJwt = (claims) => `${b64({ alg: 'none' })}.${b64(claims)}.x`;
const SCOPES = { conversation: 'ticket:read card change:draft', draft: 'ticket:read card draft:edit', plan: 'ticket:read card plan:edit', ask: 'ticket:read' };

http.createServer(async (rq, rs) => {
  let raw = '';
  for await (const c of rq) raw += c;
  const form = Object.fromEntries(new URLSearchParams(raw));
  if (rq.url.startsWith('/token') && form.grant_type === 'urn:gekko:grant:job') {
    const job = form.job_id ?? '';
    console.error(JSON.stringify({ stub: 'idp', fields: Object.keys(form).sort(), job }));
    if (!job.startsWith('plan:')) {
      rs.writeHead(400, { 'content-type': 'application/json' });
      rs.end(JSON.stringify({ error: 'invalid_grant', error_description: `仕事が動いていない: ${job}` }));
      return;
    }
    rs.writeHead(200, { 'content-type': 'application/json' });
    rs.end(JSON.stringify({ access_token: fakeJwt({ sub: 'spiffe://probe/report', scope: 'plan:write', gekko_origin: { user: 'alice', job, ticket: job.split(':')[1] } }) }));
    return;
  }
  if (rq.url.startsWith('/token')) {
    const scene = form.gekko_scene;
    console.error(JSON.stringify({ stub: 'idp', fields: Object.keys(form).sort(), scene, ticket: form.gekko_ticket ?? null }));
    if (!SCOPES[scene]) {
      rs.writeHead(400, { 'content-type': 'application/json' });
      rs.end(JSON.stringify({ error: 'invalid_grant', error_description: `知らない場面: ${scene}` }));
      return;
    }
    rs.writeHead(200, { 'content-type': 'application/json' });
    rs.end(JSON.stringify({ access_token: fakeJwt({ sub: 'alice', act: { sub: 'spiffe://probe/conversation' }, scope: SCOPES[scene], gekko_origin: { user: 'alice', scene, ticket: form.gekko_ticket } }) }));
    return;
  }
  // STS の GetWebIdentityToken（boto3 が AWS_ENDPOINT_URL_STS でここへ来る）
  console.error(JSON.stringify({ stub: 'sts', action: form.Action }));
  rs.writeHead(200, { 'content-type': 'text/xml' });
  rs.end(`<GetWebIdentityTokenResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><GetWebIdentityTokenResult><WebIdentityToken>${fakeJwt({ sub: 'spiffe://probe/conversation' })}</WebIdentityToken><Expiration>2030-01-01T00:00:00Z</Expiration></GetWebIdentityTokenResult><ResponseMetadata><RequestId>probe</RequestId></ResponseMetadata></GetWebIdentityTokenResponse>`);
}).listen(9001, '127.0.0.1');

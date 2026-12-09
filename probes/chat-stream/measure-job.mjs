// 本物のランチャーと agent.js を、報告のロール（GEKKO_AGENT_ROLE=report）で呼び、AI の仕事の mode を確かめる（L4、4c-1c）。
const call = async (payload) => {
  const res = await fetch('http://127.0.0.1:8080/invocations', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(payload) });
  return res.json();
};
let failed = 0;
const check = (name, ok, got) => { if (!ok) failed++; console.log(`[${ok ? '合格' : '不合格'}] ${name}${got === undefined ? '' : `: ${JSON.stringify(got)}`}`); };

const plan = await call({ mode: 'job', jobId: 'plan:W-1:work-drafted', kind: 'plan', prompt: '作業チケット W-1 の計画を下書きする' });
check('仕事のトークンを得て、AI が終わる（トークンは主張だけ返す）', plan.isError === false && plan.turns === 3 && plan.token?.scope === 'plan:write' && plan.token?.gekko_origin?.job === 'plan:W-1:work-drafted', plan);

const bundles = await call({ mode: 'job', jobId: 'bundles:repo:requested-1', kind: 'bundles', prompt: '束ね方の案' });
check('IdP が仕事を拒むと、AI を起こさずに error を返す', /仕事が動いていない/.test(bundles.error ?? '') && bundles.turns === undefined, bundles);

const unknown = await call({ mode: 'job', jobId: 'plan:W-1:x', kind: 'review', prompt: 'x' });
check('指示に節のない仕事の種類は、AI を起こさずに error を返す', /仕事 review の指示がない/.test(unknown.error ?? ''), unknown);

const chat = await call({ mode: 'chat', humanToken: 'x', scene: 'conversation', prompt: 'x' });
check('報告の Runtime は、チャットの mode を受けない', /mode chat を受けない/.test(chat.error ?? ''), chat);
console.log(failed ? `不合格 ${failed} 件` : 'すべて合格');
process.exit(failed ? 1 : 0);

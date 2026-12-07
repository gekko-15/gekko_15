// 会話の Lambda。アプリの API が、発言を置いた後に非同期で起こす（再試行しない）。
// 会話の Runtime を、話している人間のトークンを付けて呼ぶ。ランチャーがそのトークンと JWT-SVID を IdP で交換し、
// sub が人間、act が会話のエージェントのトークンで AI を動かす（事実 6-9）。人間のトークンは箱に入らない。
// 人間のトークンは、この呼び出しの中だけで使い、記録にもログにも出さない。記録に書くのは、返事と、交換したトークンの主張だけである。
import { randomUUID } from 'node:crypto';
import { BedrockAgentCoreClient, InvokeAgentRuntimeCommand } from '@aws-sdk/client-bedrock-agentcore';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { putMessage, type ConversationMessage } from '../lib/store.ts';
import { nowIso } from '../lib/model.ts';

const ssm = new SSMClient({});
const agentcore = new BedrockAgentCoreClient({});
let runtimeArn: string | undefined;

export interface ConverseEvent {
  message: ConversationMessage;
  humanToken: string;
}

export async function handler(e: ConverseEvent): Promise<void> {
  const m = e.message;
  try {
    runtimeArn ??= (await ssm.send(new GetParameterCommand({ Name: process.env.CONVERSATION_RUNTIME_PARAM }))).Parameter!.Value!;
    const r = await agentcore.send(new InvokeAgentRuntimeCommand({
      agentRuntimeArn: runtimeArn, runtimeSessionId: `gekko15-conv-${randomUUID()}`, contentType: 'application/json', accept: 'application/json',
      payload: new TextEncoder().encode(JSON.stringify({ mode: 'conversation', humanToken: e.humanToken, message: m.message })),
    }));
    const body = JSON.parse(r.response ? await r.response.transformToString() : '{}');
    if (body.error) {
      await putMessage({ ...m, status: 'error', error: String(body.error).slice(0, 500), repliedAt: nowIso() });
    } else {
      await putMessage({
        ...m, status: body.isError ? 'error' : 'done', reply: String(body.reply ?? '').slice(0, 20000), turns: body.turns,
        token: { sub: body.token?.sub, act: body.token?.act, scope: body.token?.scope }, repliedAt: nowIso(),
      });
    }
    console.log(JSON.stringify({ msg: 'conversation replied', id: m.id, user: m.user, ok: !body.error && !body.isError, turns: body.turns }));
  } catch (err) {
    console.log(JSON.stringify({ msg: 'conversation failed', id: m.id, user: m.user, error: (err as Error).name }));
    await putMessage({ ...m, status: 'error', error: `${(err as Error).name}: ${(err as Error).message}`.slice(0, 500), repliedAt: nowIso() });
  }
}

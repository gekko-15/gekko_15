// 推論のトークン（claude.ai のサブスクリプションのトークン）を、AgentCore Identity の API キーの資格情報として置く。持ち主が流す。
// Box のゲートウェイが箱の外で要求に付け、箱の中の AI には代用の文字列だけが見える（事実 5-2）。
// 置くと、AgentCore Identity が Secrets Manager に秘密を 1 つ作る（月 0.4 ドル。許した固定費）。
// トークンは環境変数 CLAUDE_CODE_OAUTH_TOKEN から読む。画面にも、ファイルにも、コマンドの引数にも出さない。
// 使い方（app/ で）:
//   read -rs CLAUDE_CODE_OAUTH_TOKEN && export CLAUDE_CODE_OAUTH_TOKEN   # 貼り付けても画面に出ない
//   node scripts/put-inference-token.mjs            # 置くか、置き直す
//   node scripts/put-inference-token.mjs --delete   # 消す（片付けのとき。エージェントのスタックを消した後）
import {
  BedrockAgentCoreControlClient, CreateApiKeyCredentialProviderCommand, DeleteApiKeyCredentialProviderCommand,
  GetApiKeyCredentialProviderCommand, UpdateApiKeyCredentialProviderCommand,
} from '@aws-sdk/client-bedrock-agentcore-control';

const NAME = 'gekko15-anthropic'; // infra/agents-stack.ts の INFERENCE_CREDENTIAL と同じ
const ctl = new BedrockAgentCoreControlClient({ region: 'ap-northeast-1' });

const exists = async () => {
  try {
    await ctl.send(new GetApiKeyCredentialProviderCommand({ name: NAME }));
    return true;
  } catch (e) {
    if (e.name === 'ResourceNotFoundException') return false;
    throw e;
  }
};

if (process.argv.includes('--delete')) {
  if (await exists()) {
    await ctl.send(new DeleteApiKeyCredentialProviderCommand({ name: NAME }));
    console.log(`消した: ${NAME}（秘密は Secrets Manager の削除の予定に入る）`);
  } else {
    console.log(`もうない: ${NAME}`);
  }
  process.exit(0);
}

const token = process.env.CLAUDE_CODE_OAUTH_TOKEN ?? '';
if (!token.startsWith('sk-ant-oat01-')) {
  console.error('環境変数 CLAUDE_CODE_OAUTH_TOKEN に、sk-ant-oat01- で始まるトークンがない（claude setup-token で作る）');
  process.exit(1);
}
if (await exists()) {
  await ctl.send(new UpdateApiKeyCredentialProviderCommand({ name: NAME, apiKey: token }));
  console.log(`置き直した: ${NAME}`);
} else {
  await ctl.send(new CreateApiKeyCredentialProviderCommand({ name: NAME, apiKey: token }));
  console.log(`置いた: ${NAME}`);
}
console.log('この端末の環境変数は、もう要らない: unset CLAUDE_CODE_OAUTH_TOKEN');

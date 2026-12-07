// passkey でのログイン（Cognito の 4 つのトリガー）。判定は lib/login-passkey.ts にある。
// アプリのクライアントの ID は、SSM のパラメーター（CLIENTS_PARAM、JSON の { passkey, enroll }）から読む。
// 環境変数に入れると、ユーザープール、トリガー、クライアントの間で依存が循環するためである。
// ログに、答え（assertion）とトークンを出さない。出すのは、トリガー、利用者、合否、理由だけにする。
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { createChallenge, defineNext, preAuthRefusal, verifyLogin, type ChallengeResult } from '../lib/login-passkey.ts';
import { getPasskey, listPasskeys } from '../lib/store.ts';

interface CognitoTriggerEvent {
  triggerSource: string;
  userName: string;
  callerContext?: { clientId?: string };
  request: {
    session?: ChallengeResult[];
    userNotFound?: boolean;
    challengeName?: string;
    privateChallengeParameters?: Record<string, string>;
    challengeAnswer?: string;
  };
  response: Record<string, unknown>;
}

const ssm = new SSMClient({});
let clients: Promise<{ passkey: string; enroll: string }> | undefined;
async function passkeyClient(): Promise<string> {
  clients ??= ssm.send(new GetParameterCommand({ Name: process.env.CLIENTS_PARAM! })).then((r) => JSON.parse(r.Parameter!.Value!));
  try {
    return (await clients).passkey;
  } catch (e) {
    clients = undefined;
    throw e;
  }
}

const log = (o: Record<string, unknown>) => console.log(JSON.stringify({ msg: 'login passkey', ...o }));

export async function handler(event: CognitoTriggerEvent): Promise<CognitoTriggerEvent> {
  const user = event.userName;
  const fromPasskeyClient = !!event.callerContext?.clientId && event.callerContext.clientId === (await passkeyClient());
  switch (event.triggerSource) {
    case 'PreAuthentication_Authentication': {
      const active = fromPasskeyClient || event.request.userNotFound ? 0 : (await listPasskeys(user)).length;
      const refusal = preAuthRefusal(fromPasskeyClient, active);
      log({ trigger: 'pre', user, fromPasskeyClient, ok: refusal === null });
      // Cognito は、トリガーのエラーで認証を止め、そのメッセージを返す
      if (refusal) throw new Error(refusal);
      break;
    }
    case 'DefineAuthChallenge_Authentication': {
      const d = defineNext(event.request.session ?? [], !!event.request.userNotFound, fromPasskeyClient);
      Object.assign(event.response, d);
      log({ trigger: 'define', user, fromPasskeyClient, tries: event.request.session?.length ?? 0, issueTokens: d.issueTokens, fail: d.failAuthentication });
      break;
    }
    case 'CreateAuthChallenge_Authentication': {
      const ids = event.request.userNotFound ? [] : (await listPasskeys(user)).map((p) => p.credentialId);
      Object.assign(event.response, createChallenge(ids));
      log({ trigger: 'create', user, passkeys: ids.length });
      break;
    }
    case 'VerifyAuthChallengeResponse_Authentication': {
      // getPasskey は既定で失効した passkey を返さないので、失効した passkey ではログインできない
      const reason = event.request.userNotFound
        ? '利用者がいない'
        : await verifyLogin(user, event.request.privateChallengeParameters?.challenge, event.request.challengeAnswer ?? '', {
            rpId: process.env.RP_ID!,
            origin: process.env.APP_ORIGIN!,
            publicKeyOf: (u, id) => getPasskey(u, id),
          });
      event.response.answerCorrect = reason === null;
      log({ trigger: 'verify', user, ok: reason === null, ...(reason ? { reason } : {}) });
      break;
    }
    default:
      throw new Error(`知らないトリガー: ${event.triggerSource}`);
  }
  return event;
}

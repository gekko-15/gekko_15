// IdP の署名の鍵を作るカスタムリソース。P-256 の鍵を Lambda の中で作り、SSM の SecureString（AWS 管理のキー）に置く。
// 鍵は手元にもログにも出ない。スタックを消すと、パラメーターも消す。作り直すと kid が変わり、それまでのトークンは確かめられなくなる。
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { DeleteParameterCommand, PutParameterCommand, SSMClient } from '@aws-sdk/client-ssm';

const ssm = new SSMClient({});

interface Event { RequestType: 'Create' | 'Update' | 'Delete'; PhysicalResourceId?: string; ResourceProperties: { ParameterName: string } }

export async function handler(e: Event) {
  const name = e.ResourceProperties.ParameterName;
  if (e.RequestType === 'Delete') {
    await ssm.send(new DeleteParameterCommand({ Name: name })).catch((err) => {
      if (err.name !== 'ParameterNotFound') throw err;
    });
    return { PhysicalResourceId: e.PhysicalResourceId };
  }
  // 更新では鍵を作り直さない（パラメーターの名前が変わったときだけ作る）
  if (e.RequestType === 'Update' && e.PhysicalResourceId === name) return { PhysicalResourceId: name };
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = { ...privateKey.export({ format: 'jwk' }), kid: `gekko15-${randomBytes(6).toString('hex')}`, alg: 'ES256' };
  await ssm.send(new PutParameterCommand({ Name: name, Type: 'SecureString', Value: JSON.stringify(jwk), Overwrite: true, Description: 'gekko15 IdP signing key (ES256 JWK)' }));
  return { PhysicalResourceId: name };
}

// カスタムリソース: エージェントのイメージを CodeBuild（ARM）で作り、ECR に置く。手元に Docker の ARM の環境が要らない。
// onEvent がビルドを始め、isComplete がビルドの終わりを待つ（CDK の Provider の枠組み）。消すときは何もしない（保管庫ごと消える）。
import { BatchGetBuildsCommand, CodeBuildClient, StartBuildCommand } from '@aws-sdk/client-codebuild';

const cb = new CodeBuildClient({});

interface Props {
  ProjectName: string;
  SourceBucket: string;
  SourceKey: string;
  ImageUri: string;
  McpHost: string;
}

type Event = {
  RequestType: 'Create' | 'Update' | 'Delete';
  PhysicalResourceId?: string;
  ResourceProperties: Props & { ServiceToken: string };
  Data?: { BuildId?: string };
};

export async function onEvent(e: Event) {
  const p = e.ResourceProperties;
  if (e.RequestType === 'Delete') return { PhysicalResourceId: e.PhysicalResourceId };
  const r = await cb.send(new StartBuildCommand({
    projectName: p.ProjectName,
    sourceTypeOverride: 'S3',
    sourceLocationOverride: `${p.SourceBucket}/${p.SourceKey}`,
    environmentVariablesOverride: [
      { name: 'IMAGE_URI', value: p.ImageUri, type: 'PLAINTEXT' },
      { name: 'MCP_HOST', value: p.McpHost, type: 'PLAINTEXT' },
    ],
  }));
  console.log(JSON.stringify({ msg: 'image build started', buildId: r.build?.id }));
  return { PhysicalResourceId: p.ImageUri, Data: { BuildId: r.build!.id!, ImageUri: p.ImageUri } };
}

export async function isComplete(e: Event) {
  if (e.RequestType === 'Delete') return { IsComplete: true };
  const id = e.Data?.BuildId;
  if (!id) throw new Error('ビルドの ID がない');
  const b = (await cb.send(new BatchGetBuildsCommand({ ids: [id] }))).builds?.[0];
  const status = b?.buildStatus ?? 'UNKNOWN';
  if (status === 'IN_PROGRESS') return { IsComplete: false };
  if (status !== 'SUCCEEDED') throw new Error(`イメージのビルドが ${status} で終わった（${id}）。CodeBuild のログを見る`);
  return { IsComplete: true, Data: { ImageUri: e.ResourceProperties.ImageUri, BuildId: id } };
}

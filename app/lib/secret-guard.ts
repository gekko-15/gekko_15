// 推論のトークンの形の文字列を含む書き込みを拒む（R-82、判断 2）。
// チケットの API、MCP サーバーの「結果を置く」、コミットを作るサービスが、書き込む前に呼ぶ。

const INFERENCE_TOKEN = /sk-ant-/;

/** 文字列、配列、オブジェクトを深く見て、推論のトークンの形を含む場所（JSON のパス）を返す。なければ null。 */
export function findInferenceToken(value: unknown, path = '$'): string | null {
  if (typeof value === 'string') return INFERENCE_TOKEN.test(value) ? path : null;
  if (value instanceof Uint8Array) return findInferenceToken(Buffer.from(value).toString('utf8'), path);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findInferenceToken(value[i], `${path}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (INFERENCE_TOKEN.test(k)) return `${path}.<key>`;
      const hit = findInferenceToken(v, `${path}.${k}`);
      if (hit) return hit;
    }
  }
  return null;
}

export class InferenceTokenRejected extends Error {
  readonly path: string;
  constructor(path: string) {
    // 値そのものはメッセージに入れない。ログに写さないためである。
    super(`推論のトークンの形の文字列を含む書き込みは受け付けない（場所: ${path}）`);
    this.name = 'InferenceTokenRejected';
    this.path = path;
  }
}

/** 推論のトークンの形を含めば例外を投げる。 */
export function assertNoInferenceToken(value: unknown): void {
  const hit = findInferenceToken(value);
  if (hit) throw new InferenceTokenRejected(hit);
}

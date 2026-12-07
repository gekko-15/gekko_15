# gekko 自身の実装

**この文書の読み手:** gekko を作る・試す開発者と、デプロイする持ち主。Node.js と AWS の基礎は知っている前提。何を作るかは [設計書](../docs/design.md)、今どこまで作ったかと合格の基準は [計画の 7 節](../work/plan.md#7-全体を薄く通す段階-4) にある。

## 要旨
- **今あるもの:** 署名を確かめるサービス、IdP、MCP サーバーの判定の部品（`lib/`）と、その単体の試験（`test/`）。AWS の資源はまだ作っていない。
- **試験:** `npm test` で回す。AWS も GitHub も呼ばない。passkey と JWT-SVID は、試験の中で作った鍵で模す。
- **動く環境:** Node 24。TypeScript は、ビルドせず、Node が型を外して直に走らせる。

## 試験を回す
```sh
cd app
npm ci
npm test          # 単体の試験
npm run typecheck # 型の検査
```

## 部品
| ファイル | 役割 | 満たす要件 |
|---|---|---|
| `lib/signature.ts` | passkey の署名、チェックリスト、承認者と提出者の別、提出からの中身の一致を確かめる | R-43〜R-46、R-48 |
| `lib/idp.ts` | JWT-SVID を確かめ、作業のトークンを出す。会話の AI と、先のサービス宛てのトークンを交換する | R-73、R-74、R-76、R-77 |
| `lib/mcp-auth.ts` | MCP サーバーが、`x-gekko-token` のトークンと、作業チケットと出発のコミットを確かめる | R-72、R-75 |
| `lib/secret-guard.ts` | `sk-ant-` で始まる文字列を含む書き込みを拒む | R-82 |
| `lib/hash.ts` | キーの順番によらない中身のハッシュ | R-66〜R-71 |

## 試験の文字列の約束
推論のトークンの形の試験の文字列は、コードに完全な形で書かず、`test/helpers.ts` の `fakeInferenceToken()` で実行時に組み立てる。アカウント ID の形の数字も書かない。

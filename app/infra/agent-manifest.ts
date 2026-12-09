// 作業のエージェントのバージョンの中身（R-47）。画面と一緒に agent/manifest.json として置き、承認者が承認の前に読む。
// 手元の通し（local/server.ts）も同じものを出す。
/**
 * 指示の本文は agent/instructions/work.md を置く。
 * ツールは、作業のトークンの scope（work）で使える MCP サーバーのツールである（lib/mcp-auth.ts）。
 */
export const AGENT_MANIFEST = {
  model: 'Claude Code の既定のモデル（claude.ai のサブスクリプション。agent/agent.js は --model を渡さない）',
  tools: ['run_tests', 'put_result', 'Claude Code の組み込みのツール（ワーキングコピーの中だけ）'],
  skills: 'なし（4c ではスキルを渡さない。渡すのは指示と、出発のコミットの CLAUDE.md だけ）',
};

// 手元の通し（4c-1d）の、Runtime の AI の代わり。推論は使わず、台本で答える。
// トークンは本物の IdP の部品（lib/idp.ts）で交換し、書き込みは本物の MCP サーバー（functions/mcp.ts）を通す。
// そのため、場面の scope、仕事のトークン、MCP サーバーの確かめは、本物と同じ判定を通る。
// 返事は、ランチャーと同じ SSE の行（token、text、tool_start、tool_end、result）で流す。
// ツールの後の本文は、少し待ってからまとめて出す（事実 8-5 の届き方を真似る）。
// LOCAL_AI=claude のときは、チャットと仕事で、台本の代わりに手元の Claude Code（claude -p）を、本物の指示の節と手元の MCP サーバーで動かす。
// 推論は、手元の claude.ai のサブスクリプションを使う。手元の機械を守るため、組み込みのツールは渡さず（--tools ''）、
// 使えるのは gekko の MCP サーバーのツールだけにする。箱（Box）の中ではないので、本物と同じ閉じ込めは確かめられない。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { decodeJwt, SignJWT, type CryptoKey } from 'jose';
import { exchangeConversation, issueJobToken, IdpRejected, type IdpConfig } from '../lib/idp.ts';
import { getTicket, listTickets } from '../lib/store.ts';
import { openChanges } from '../lib/tickets.ts';
import type { WorkTicket } from '../lib/model.ts';
import { body } from './fake-aws.ts';

export interface FakeAiConfig {
  idp: IdpConfig;
  sts: { key: CryptoKey; kid: string; issuer: string; audience: string };
  agents: { conversation: string; report: string };
  mcp: (event: any) => Promise<{ statusCode: number; body: string }>;
  /** 断片の間の待ち（ミリ秒）。試験を速くするときに小さくする。 */
  pace: number;
  /** 本物の Claude Code で動かすときの、手元の MCP サーバーの URL。なければ台本で答える。 */
  realMcpUrl?: string;
}

const INSTRUCTIONS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'agent', 'instructions');

/** 指示のうち、共通の部分と、その名前の節だけを返す（launcher.py の section_instructions と同じ分け方）。 */
export function sectionInstructions(role: string, header: string, name: string): string {
  const parts = fs.readFileSync(path.join(INSTRUCTIONS, `${role}.md`), 'utf8').split(`\n## ${header}: `);
  const named = new Map(parts.slice(1).map((p) => [p.split('\n', 1)[0].trim(), `## ${header}: ${p}`]));
  const sec = named.get(name);
  if (!sec) throw new Error(`${header} ${name} の指示がない`);
  return `${parts[0].trimEnd()}\n\n${sec}`;
}

/** 手元の Claude Code を起こす。組み込みのツールは渡さず、gekko の MCP サーバーのツールだけを許す。 */
function spawnClaude(args: string[], token: string, mcpUrl: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gekko-local-ai-'));
  const cfgFile = path.join(dir, 'mcp.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ mcpServers: { gekko: { type: 'http', url: mcpUrl, headers: { 'x-gekko-token': token } } } }), { mode: 0o600 });
  const child = spawn('claude', [...args, '--setting-sources', 'user', '--no-session-persistence', '--mcp-config', cfgFile, '--strict-mcp-config', '--tools', '', '--allowedTools', 'mcp__gekko'], { cwd: dir, env: process.env });
  child.on('close', () => fs.rmSync(dir, { recursive: true, force: true }));
  return child;
}

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const sse = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;

export function fakeAi(cfg: FakeAiConfig) {
  const svid = (sub: string) => new SignJWT({}).setProtectedHeader({ alg: 'RS256', kid: cfg.sts.kid }).setIssuer(cfg.sts.issuer).setAudience(cfg.sts.audience)
    .setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(cfg.sts.key);

  async function mcp(token: string, name: string, args: unknown): Promise<{ ok: boolean; text: string }> {
    const r = await cfg.mcp({
      rawPath: '/mcp', requestContext: { http: { method: 'POST', path: '/mcp' } },
      headers: { 'x-gekko-token': token, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const j = JSON.parse(r.body);
    return { ok: !j.result?.isError, text: j.result?.content?.[0]?.text ?? JSON.stringify(j.error ?? j) };
  }

  const claims = (token: string) => {
    const c = decodeJwt(token) as any;
    return { iss: c.iss, sub: c.sub, act: c.act?.sub ?? null, scope: c.scope, aud: c.aud, gekko_origin: c.gekko_origin };
  };

  /** 新しい発言の本文と ID を、プロンプトから取り出す。 */
  const newMessage = (prompt: string) => {
    const m = /## 新しい発言（#(\d+)、messageId: ([^）]+)）\n([\s\S]*)$/.exec(prompt);
    return { seq: Number(m?.[1] ?? 0), id: m?.[2] ?? '', text: (m?.[3] ?? '').trim() };
  };

  /** チャット: 場面ごとの台本。前の本文、ツール、後の本文の順に流す。 */
  async function* chat(p: any): AsyncGenerator<string> {
    let token: string;
    try {
      token = await exchangeConversation(cfg.idp, { subjectToken: p.humanToken, actorToken: await svid(cfg.agents.conversation), scene: p.scene, ticket: p.ticket || undefined });
    } catch (e) {
      // ランチャーは、IdP が拒むと流さずに JSON で答える。ここでは error の行で返す
      yield sse({ type: 'error', error: `IdP が拒んだ: ${(e as Error).message}` });
      return;
    }
    yield sse({ type: 'token', token: claims(token) });
    if (cfg.realMcpUrl) {
      yield* realChat(p, token, cfg.realMcpUrl);
      return;
    }
    const msg = newMessage(p.prompt);
    const say = async function* (text: string, pace = cfg.pace) {
      for (const part of text.match(/.{1,6}/gsu) ?? []) {
        yield sse({ type: 'text', text: part });
        await sleep(pace);
      }
    };
    const tool = async function* (name: string, args: unknown) {
      yield sse({ type: 'tool_start', name: `mcp__gekko__${name}` });
      const r = await mcp(token, name, args);
      await sleep(cfg.pace * 4);
      yield sse({ type: 'tool_end', name: `mcp__gekko__${name}` });
      // ツールの後は、しばらく何も出さずに待ってから、まとめて出す（事実 8-5）
      await sleep(cfg.pace * 12);
      return r;
    };
    let turns = 1;
    if (p.scene === 'conversation') {
      if (/まとめ|束ね/.test(msg.text) && !/システム:/.test(msg.text)) {
        const open = openChanges(await listTickets());
        if (!open.length) {
          yield* say('起票した未着手の変更チケットがないので、まだ束ねられません。');
        } else {
          const ids = open.slice(0, 5).map((c) => c.id);
          yield* say('未着手の変更チケットの束ね方を、カードで尋ねます。');
          const r = yield* tool('propose_choices', {
            messageId: msg.id, question: '未着手の変更チケットを、どう作業チケットに束ねますか',
            options: [
              { label: `${ids.join('と')}を 1 つの作業にする`, reason: '同じ画面の変更で、まとめて確かめられる', recommended: true, changeIds: ids },
              { label: 'まだ束ねない', reason: '要求をもう少し詰めてから束ねる' },
            ],
          });
          turns++;
          yield* say(r.ok ? 'カードから選んでください。' : `カードを出せませんでした: ${r.text}`, 1);
        }
      } else if (/システム:/.test(msg.text)) {
        yield* say(`承知しました。${/作業チケット (W-\d+)/.exec(msg.text)?.[1] ?? ''} の計画は、AI の仕事が下書きします。`);
      } else {
        yield* say('分かりました。変更チケットの下書きを作ります。');
        const what = msg.text.slice(0, 200);
        const r = yield* tool('draft_change', {
          title: what.replace(/[。\n].*$/s, '').slice(0, 40), what, background: '利用者から、今の上限では足りないという声がある。',
          excerpt: `${msg.seq} 人: ${what}`, acceptance: '- 変更の後に、受け入れの目安の値で動くことを、外から確かめられる', triggerMessageId: msg.id,
        });
        turns++;
        const id = /"ticket":"([A-Z]-\d+)"/.exec(r.text)?.[1] ?? /([A-Z]-\d+)/.exec(r.text)?.[1] ?? '';
        yield* say(r.ok ? `下書き ${id} を作りました。下書きのチャットで詰めて、passkey で起票してください。` : `下書きを作れませんでした: ${r.text}`, 1);
      }
    } else if (p.scene === 'draft') {
      const t = await getTicket(p.ticket);
      const acceptance = `${(t?.content as any)?.acceptance ?? ''}\n- ${msg.text.slice(0, 120)}`.trim();
      yield* say('受け入れの目安を書き直します。');
      const r = yield* tool('update_draft', { ticket: p.ticket, acceptance });
      turns++;
      yield* say(r.ok ? '書き直しました。右の要求の文書で確かめてください。' : `書き直せませんでした: ${r.text}`, 1);
    } else if (p.scene === 'plan') {
      const t = (await getTicket(p.ticket)) as WorkTicket | undefined;
      if (/直|足して/.test(msg.text) && t?.content.plan) {
        yield* say('計画の補足を書き直します。');
        const r = yield* tool('update_plan_draft', { ticket: p.ticket, plan: { ...t.content.plan, notes: `${t.content.plan.notes ? `${t.content.plan.notes}\n` : ''}${msg.text.slice(0, 200)}` } });
        turns++;
        yield* say(r.ok ? '補足に足しました。' : `書き直せませんでした: ${r.text}`, 1);
      } else {
        yield* say('推奨は、今の計画のまま確かめに答えることです。達成の基準は、受け入れの目安をそのまま試験にしています。');
      }
    } else {
      yield* say('推奨: 承認してよいと考えます。根拠は、計画の達成の基準が変更チケットの受け入れの目安と一致し、打ち切りの基準が上限の中にあることです。');
    }
    yield sse({ type: 'result', turns, isError: false, subtype: 'success' });
  }

  /** 本物の Claude Code のチャット。agent.js と同じ引数で起こし、stream-json の行を SSE の行にする。 */
  async function* realChat(p: any, token: string, mcpUrl: string): AsyncGenerator<string> {
    const child = spawnClaude(['-p', String(p.prompt), '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--append-system-prompt', sectionInstructions('conversation', '場面', p.scene), '--max-turns', '8'], token, mcpUrl);
    const tools = new Map<string, string>();
    let result = false;
    let err = '';
    child.stderr.on('data', (d) => { err = (err + d).slice(-500); });
    for await (const line of readline.createInterface({ input: child.stdout })) {
      let j: any;
      try { j = JSON.parse(line); } catch { continue; }
      if (j.type === 'stream_event') {
        const ev = j.event ?? {};
        if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') {
          tools.set(ev.content_block.id, ev.content_block.name);
          yield sse({ type: 'tool_start', name: ev.content_block.name });
        } else if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && ev.delta.text) {
          yield sse({ type: 'text', text: ev.delta.text });
        }
      } else if (j.type === 'user') {
        for (const c of j.message?.content ?? []) if (c?.type === 'tool_result') yield sse({ type: 'tool_end', name: tools.get(c.tool_use_id) ?? '' });
      } else if (j.type === 'result') {
        result = true;
        yield sse({ type: 'result', turns: j.num_turns, isError: !!j.is_error, subtype: j.subtype });
      }
    }
    if (!result) yield sse({ type: 'error', error: `claude が結果を出さずに終わった: ${err.slice(-200)}` });
  }

  /** 本物の Claude Code の仕事。流さずに終わりを待つ。 */
  function realJob(p: any, token: string, mcpUrl: string): Promise<unknown> {
    const child = spawnClaude(['-p', String(p.prompt), '--output-format', 'json', '--append-system-prompt', sectionInstructions('report', '仕事', String(p.kind)), '--max-turns', '10'], token, mcpUrl);
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    return new Promise((ok) => child.on('close', () => {
      try {
        const j = JSON.parse(out);
        ok({ turns: j.num_turns, isError: j.is_error, subtype: j.subtype, result: String(j.result ?? '').slice(0, 500) });
      } catch {
        ok({ error: `claude の出力を読めない: ${out.slice(-200)}` });
      }
    }));
  }

  /** まとめ: 新しい発言から、目的と分かったことの行を出す（段階 2.6 の ops の形）。 */
  function summary(p: any) {
    const lines = String(p.input).split('新しい発言:')[1]?.split('\n').filter((l) => /^\d+ 人:/.test(l)) ?? [];
    const seqs = lines.map((l) => Number(/^(\d+)/.exec(l)![1]));
    const ops: unknown[] = [];
    if (seqs.length) {
      ops.push({ op: 'set', sec: 'purpose', key: 'p1', text: '貸し出しの規則を変える依頼を、変更チケットにする', src: [seqs[0]] });
      const last = lines.at(-1)!.replace(/^\d+ 人:\s*/, '');
      ops.push({ op: 'set', sec: 'facts', key: `f${seqs.at(-1)}`, text: `#${seqs.at(-1)} で「${last.slice(0, 24)}」と話した`, src: [seqs.at(-1)] });
    }
    return { out: { ops }, seconds: 0.1 };
  }

  /** AI の仕事: 計画の下書きか、束ね方の案。 */
  async function job(p: any) {
    let token: string;
    try {
      token = await issueJobToken(cfg.idp, { svid: await svid(cfg.agents.report), jobId: String(p.jobId) });
    } catch (e) {
      if (e instanceof IdpRejected) return { error: `IdP が拒んだ: ${e.message}` };
      throw e;
    }
    if (cfg.realMcpUrl) return realJob(p, token, cfg.realMcpUrl);
    await sleep(cfg.pace * 10);
    const kind = String(p.jobId).split(':')[0];
    if (kind === 'plan') {
      const ticket = String(p.jobId).split(':')[1];
      const t = (await getTicket(ticket)) as WorkTicket | undefined;
      const plan = {
        purpose: `${t?.title ?? ticket} を、受け入れの目安どおりに変える`,
        goal: '貸し出しの日数の上限を 14 日にする',
        done: ['10 日で貸すと 201 を返す', '15 日で貸すと 400 を返す', '既存の試験が通る'],
        cutoff: { maxTurns: 30, deadlineMinutes: 30 },
        steps: ['上限の定数を探す', '上限を 14 にする', '境目の試験を足す', 'run_tests で確かめる'],
        notes: '',
      };
      const checks = [
        { section: 'goal', question: '上限は 14 日でよいか', options: [
          { label: '14 日', reason: '変更チケットの要求どおり', recommended: true, value: plan.goal },
          { label: '10 日', reason: '小さく変えて様子を見る', value: '貸し出しの日数の上限を 10 日にする' }] },
        { section: 'cutoff', question: '打ち切りの基準は', options: [
          { label: 'ターン 30 回、期限 30 分', reason: '変更は小さく、足りる', recommended: true, value: plan.cutoff },
          { label: 'ターン 60 回、期限 60 分', reason: '試験の直しに手間取るときの余裕', value: { maxTurns: 60, deadlineMinutes: 60 } }] },
      ];
      const r = await mcp(token, 'put_plan_draft', { ticket, plan, checks });
      return r.ok ? { turns: 2, isError: false, subtype: 'success' } : { turns: 2, isError: true, subtype: 'error', error: r.text };
    }
    const open = openChanges(await listTickets());
    const add = [];
    if (open.length) add.push({ viewpoint: '最初に起票したものだけ', difference: '1 件だけで、小さく確かめられる', changeIds: [open[0].id], reason: '変更が小さく、すぐに確かめられる' });
    if (open.length >= 2) add.push({ viewpoint: '未着手をまとめて', difference: 'すべてを 1 つの作業にする', changeIds: open.slice(0, 5).map((c) => c.id), reason: '同じ規則の変更で、試験をまとめられる' });
    if (!add.length) return { turns: 1, isError: false, subtype: 'success' };
    const r = await mcp(token, 'put_bundles', { add });
    return r.ok ? { turns: 2, isError: false, subtype: 'success' } : { turns: 2, isError: true, subtype: 'error', error: r.text };
  }

  return async function invokeRuntime(arn: string, payload: any, accept: string) {
    const json = (o: unknown) => ({ contentType: 'application/json', response: body([JSON.stringify(o)]) });
    const role = arn.includes('report') ? 'report' : 'conversation';
    const allowed = role === 'report' ? ['job'] : ['chat', 'summary'];
    if (!allowed.includes(payload.mode)) return json({ error: `この Runtime（${role}）は mode ${payload.mode} を受けない` });
    if (payload.mode === 'summary') return json(summary(payload));
    if (payload.mode === 'job') return json(await job(payload));
    if (!accept.includes('text/event-stream')) return json({ error: 'chat は SSE で受ける' });
    return { contentType: 'text/event-stream', response: body(chat(payload)) };
  };
}

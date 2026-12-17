/**
 * CodexSdkAgentSession - @openai/codex-sdk-backed board agent session.
 *
 * Implementation sessions run in the task worktree with workspace-write
 * sandboxing. Review sessions run read-only with structured findings output.
 */

import {
  Codex,
  type CommandExecutionItem,
  type FileChangeItem,
  type McpToolCallItem,
  type ModelReasoningEffort,
  type Thread,
  type ThreadEvent,
  type ThreadItem,
  type ThreadOptions,
  type TurnOptions,
  type Usage,
} from '@openai/codex-sdk';
import { BaseAgentSession } from './BaseAgentSession';
import { findCodexBinaryPath } from '../../codex/binary';
import { classifyCodexError } from '../../codex/errors';
import {
  summarizeMcpToolCall,
  summarizeThreadItem,
  threadItemErrorMessage,
  todoListProgress,
  truncateCodexText,
} from '../../codex/threadItemPresentation';
import { readCodexTokenCounts, subtractCodexTokens, toKpmUsage, ZERO_CODEX_TOKENS, type CodexTokenCounts } from '../../codex/codexUsage';
import { REVIEW_FINDINGS_SCHEMA } from './reviewOutputContract';
import type {
  AgentCompletionSummary,
  AgentActivityKind,
  AgentSessionRole,
  AgentType,
  IAgentSession,
} from '../../../shared/agent-types';
import type { AgentEffortLevel } from '../../../shared/types';

export interface CodexSdkAgentSessionConfig {
  id: string;
  role: AgentSessionRole;
  model?: string;
  effort?: AgentEffortLevel;
  expectsFindings?: boolean;
  /** Commit the completion stats measure from; see `BaseAgentSession.diffBase`. */
  diffBase?: string | null;
  readOnly?: boolean;
}

/** Classify a Codex thread item by what it does, not by its item type name, so the renderer can stop pattern-matching. */
function activityKindFor(itemType: ThreadItem['type']): AgentActivityKind {
  switch (itemType) {
    case 'command_execution':
      return 'run';
    case 'file_change':
      return 'edit';
    case 'mcp_tool_call':
    case 'web_search':
    case 'agent_message':
    case 'reasoning':
    case 'todo_list':
    case 'error':
    case 'tool_call':
    case 'collab_tool_call':
    case 'function_call_output':
    case 'hook_prompt':
    case 'sub_agent_activity':
      return 'other';
  }
}

export class CodexSdkAgentSession extends BaseAgentSession implements IAgentSession {
  readonly agentType: AgentType = 'codex';

  private readonly model: string | undefined;
  private readonly reasoningEffort: ModelReasoningEffort | undefined;
  private readonly codex: Codex;
  private thread: Thread | null = null;
  private worktreePath: string | null = null;
  private lastAssistantMessage = '';
  private readonly structuredFindings: boolean;
  private readonly readOnly: boolean;
  private threadUsageTotal: CodexTokenCounts = ZERO_CODEX_TOKENS;

  constructor(config: CodexSdkAgentSessionConfig) {
    super(config.id, config.role, config.expectsFindings, config.diffBase);
    this.model = config.model;
    this.reasoningEffort = config.effort;
    this.structuredFindings = config.expectsFindings ?? config.role === 'review';
    this.readOnly = config.readOnly ?? config.role === 'review';
    this.codex = new Codex({
      codexPathOverride: findCodexBinaryPath(),
      // Codex 0.152 made `update_plan` opt-in. Without it the CLI stops
      // emitting `todo_list` items, and the board card's step-progress
      // ("3/7 steps") silently goes blank for every Codex run.
      config: { tools: { update_plan: { enabled: true } } },
    });
  }

  start(worktreePath: string, prompt: string): Promise<void> {
    try {
      this.assertStarting();

      this.worktreePath = worktreePath;
      this.thread = this.codex.startThread(this.buildThreadOptions(worktreePath));

      this.beginTurn(this.role === 'review' ? 'Starting Codex review...' : 'Starting Codex session...');
      this.runPromise = this.runTurn(prompt);
      return Promise.resolve();
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  respond(): Promise<void> {
    return Promise.reject(new Error('Codex board sessions do not ask follow-up questions'));
  }

  followUp(text: string): Promise<void> {
    if (this.role === 'review') {
      return Promise.reject(new Error('Codex review sessions are one-shot'));
    }

    const followUpError = this.checkFollowUpAllowed();
    if (followUpError) {
      return Promise.reject(followUpError);
    }

    if (!this.thread) {
      return Promise.reject(new Error('No active Codex thread'));
    }

    this.beginTurn('Continuing Codex session...');
    this.runPromise = this.runTurn(text);
    return Promise.resolve();
  }

  async stop(): Promise<void> {
    await this.stopSession(() => this.abortController?.abort());
  }

  getOutput(): string {
    return this.lastAssistantMessage;
  }

  protected finalOutput(): string | null {
    return this.getOutput() || null;
  }

  private buildThreadOptions(worktreePath: string): ThreadOptions {
    return {
      workingDirectory: worktreePath,
      sandboxMode: this.readOnly ? 'read-only' : 'workspace-write',
      approvalPolicy: 'never',
      networkAccessEnabled: false,
      webSearchMode: 'disabled',
      ...(this.model && { model: this.model }),
      ...(this.reasoningEffort && { modelReasoningEffort: this.reasoningEffort }),
    };
  }

  private async runTurn(prompt: string): Promise<void> {
    if (!this.thread) {
      throw new Error('Codex thread was not initialized');
    }

    await this.runGuardedTurn(async (signal) => {
      const turnOptions: TurnOptions = {
        signal,
        ...(this.structuredFindings && { outputSchema: REVIEW_FINDINGS_SCHEMA }),
      };

      const { events } = await this.thread!.runStreamed(prompt, turnOptions);

      for await (const event of events) {
        await this.handleEvent(event);
      }
    }, classifyCodexError);
  }

  private async handleEvent(event: ThreadEvent): Promise<void> {
    switch (event.type) {
      case 'thread.started':
      case 'turn.started':
        return;
      case 'item.started':
        this.handleItemStarted(event.item);
        return;
      case 'item.updated':
        this.handleItemUpdated(event.item);
        return;
      case 'item.completed':
        this.handleItemCompleted(event.item);
        return;
      case 'turn.completed':
        this.emitTurnUsage(event.usage);
        await this.maybeCompleteTurn(() => this.getCompletionSummary());
        return;
      case 'turn.failed':
        this.failTurn(new Error(event.error.message), classifyCodexError);
        return;
      case 'error':
        this.failTurn(new Error(event.message), classifyCodexError);
        return;
    }
  }

  /** The SDK reports the thread's running total, so a turn is the growth since the last one. */
  private emitTurnUsage(usage: Usage): void {
    const total = readCodexTokenCounts(usage);
    const turn = toKpmUsage(subtractCodexTokens(total, this.threadUsageTotal));
    this.threadUsageTotal = total;
    this.emit('onUsage', {
      model: this.model ?? 'codex',
      inputTokens: turn.input_tokens,
      outputTokens: turn.output_tokens,
      cacheCreationTokens: turn.cache_creation_input_tokens,
      cacheReadTokens: turn.cache_read_input_tokens,
      totalCostUsd: null,
      costUnknown: true,
      sdkSessionId: this.thread?.id ?? this.id,
    });
  }

  private handleItemStarted(item: ThreadItem): void {
    if (item.type === 'command_execution') {
      this.emitActivity({
        type: 'tool_use',
        timestamp: Date.now(),
        toolName: 'exec_command',
        toolInput: item.command,
        summary: summarizeThreadItem(item),
        status: 'running',
        kind: activityKindFor(item.type),
        callId: item.id,
      });
      return;
    }

    if (item.type === 'mcp_tool_call') {
      this.emitActivity({
        type: 'tool_use',
        timestamp: Date.now(),
        toolName: `${item.server}.${item.tool}`,
        toolInput: JSON.stringify(item.arguments),
        summary: summarizeMcpToolCall(item),
        status: 'running',
        kind: activityKindFor(item.type),
        callId: item.id,
      });
      return;
    }

    if (item.type === 'reasoning') {
      this.emitActivity({
        type: 'thinking',
        timestamp: Date.now(),
        summary: 'Thinking...',
        content: item.text,
      });
      return;
    }

    if (item.type === 'web_search') {
      this.emitActivity({
        type: 'tool_use',
        timestamp: Date.now(),
        toolName: 'web_search',
        toolInput: item.query,
        summary: summarizeThreadItem(item),
        status: 'running',
        kind: activityKindFor(item.type),
        callId: item.id,
      });
    }
  }

  private handleItemUpdated(item: ThreadItem): void {
    if (item.type !== 'todo_list') {
      return;
    }

    const { completed, total } = todoListProgress(item);
    this.emitActivity({
      type: 'system',
      timestamp: Date.now(),
      summary: `${this.role === 'review' ? 'Review' : 'Implementation'} checklist ${completed}/${total}`,
    });
  }

  private handleItemCompleted(item: ThreadItem): void {
    if (item.type === 'agent_message') {
      this.lastAssistantMessage = item.text;
      this.emitActivity({
        type: 'message',
        timestamp: Date.now(),
        summary: summarizeThreadItem(item),
        content: item.text,
      });
      return;
    }

    if (item.type === 'command_execution') {
      this.emitCommandResult(item);
      return;
    }

    if (item.type === 'file_change') {
      this.emitFileChange(item);
      return;
    }

    if (item.type === 'mcp_tool_call') {
      this.emitMcpToolResult(item);
      return;
    }

    const errorMessage = threadItemErrorMessage(item);
    if (errorMessage) {
      this.emitActivity({
        type: 'error',
        timestamp: Date.now(),
        summary: truncateCodexText(errorMessage),
        content: errorMessage,
      });
    }
  }

  private emitCommandResult(item: CommandExecutionItem): void {
    this.emitActivity({
      type: 'tool_result',
      timestamp: Date.now(),
      toolName: 'exec_command',
      summary: summarizeThreadItem(item),
      content: item.aggregated_output || undefined,
      status: item.status === 'failed' || (typeof item.exit_code === 'number' && item.exit_code !== 0)
        ? 'failed'
        : 'success',
      kind: activityKindFor(item.type),
      callId: item.id,
    });
  }

  private emitFileChange(item: FileChangeItem): void {
    this.emitActivity({
      type: 'tool_result',
      timestamp: Date.now(),
      toolName: 'apply_patch',
      summary: summarizeThreadItem(item),
      status: item.status === 'failed' ? 'failed' : 'success',
      kind: activityKindFor(item.type),
      callId: item.id,
    });
  }

  private emitMcpToolResult(item: McpToolCallItem): void {
    this.emitActivity({
      type: 'tool_result',
      timestamp: Date.now(),
      toolName: `${item.server}.${item.tool}`,
      summary: summarizeMcpToolCall(item),
      content: item.error?.message,
      status: item.status === 'failed' ? 'failed' : 'success',
      kind: activityKindFor(item.type),
      callId: item.id,
    });
  }

  private async getCompletionSummary(): Promise<AgentCompletionSummary> {
    return this.computeGitDiffSummary(this.worktreePath ?? undefined);
  }
}

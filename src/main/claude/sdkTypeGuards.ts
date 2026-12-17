/**
 * Type guards for Claude SDK message types.
 * Use these instead of type assertions (as) for runtime safety.
 */

import type {
  SDKMessage,
  SDKResultMessage,
  SDKSystemMessage,
  SDKAPIRetryMessage,
  SDKCommandsChangedMessage,
  SDKSessionStateChangedMessage,
  SDKRateLimitEvent,
  SDKRateLimitInfo,
  SDKToolProgressMessage,
  SDKBackgroundTasksChangedMessage,
  SDKInformationalMessage,
  SDKAssistantMessageError,
  SDKPartialAssistantMessage,
  SDKCompactBoundaryMessage,
  SDKModelRefusalFallbackMessage,
  SDKModelRefusalNoFallbackMessage,
  TerminalReason,
} from '@anthropic-ai/claude-agent-sdk';

export type { TerminalReason, SDKRateLimitInfo, SDKInformationalMessage };

/**
 * Check if a message is an init system message (sent when SDK initializes).
 */
export function isInitMessage(msg: SDKMessage): msg is SDKSystemMessage & { subtype: 'init' } {
  return msg.type === 'system' && 'subtype' in msg && msg.subtype === 'init';
}

/**
 * Check if a message is a mid-session slash-command list update.
 * Clients should replace their cached command list with the payload.
 */
export function isCommandsChangedMessage(msg: SDKMessage): msg is SDKCommandsChangedMessage {
  return msg.type === 'system' && 'subtype' in msg && msg.subtype === 'commands_changed';
}

/**
 * Check if result was truncated due to max tokens.
 */
export function isMaxTokensReached(msg: SDKResultMessage): boolean {
  return 'stop_reason' in msg && msg.stop_reason === 'max_tokens';
}

/**
 * Check if result was truncated due to max turns limit.
 * Uses terminal_reason when available (v0.2.91+), falls back to subtype.
 */
export function isMaxTurnsReached(msg: SDKResultMessage): boolean {
  if ('terminal_reason' in msg && msg.terminal_reason) {
    return msg.terminal_reason === 'max_turns';
  }
  return 'subtype' in msg && msg.subtype === 'error_max_turns';
}

/**
 * Extract the terminal_reason from a result message (v0.2.91+).
 * Returns undefined for older SDK versions or if not present.
 */
export function getTerminalReason(msg: SDKResultMessage): TerminalReason | undefined {
  return 'terminal_reason' in msg ? msg.terminal_reason : undefined;
}

/**
 * Check if a message is an API retry notification.
 * Emitted when an API request fails with a retryable error and will be retried.
 */
export function isApiRetryMessage(msg: SDKMessage): msg is SDKAPIRetryMessage {
  return msg.type === 'system' && 'subtype' in msg && msg.subtype === 'api_retry';
}

/**
 * Check if a message is a session state change notification.
 * Emitted when the session transitions between idle, running, or requires_action.
 */
export function isSessionStateChanged(msg: SDKMessage): msg is SDKSessionStateChangedMessage {
  return msg.type === 'system' && 'subtype' in msg && msg.subtype === 'session_state_changed';
}

/**
 * Check if a message is a rate limit event.
 * Emitted when rate limit info changes (warning, rejection, etc.).
 */
export function isRateLimitEvent(msg: SDKMessage): msg is SDKRateLimitEvent {
  return msg.type === 'rate_limit_event';
}

/**
 * Check if a message is a tool-progress heartbeat. Emitted periodically for a
 * still-running tool, carrying `tool_use_id`, `tool_name`, and
 * `elapsed_time_seconds` — lets the UI show a live timer on long calls.
 */
export function isToolProgressMessage(msg: SDKMessage): msg is SDKToolProgressMessage {
  return msg.type === 'tool_progress';
}

/**
 * Check if a message is the background-task level signal. Carries the complete
 * set of live background tasks after every membership change, so consumers
 * replace their set with `tasks` rather than pairing the task_started /
 * task_notification edges — a dropped edge can't then wedge a stale "still
 * running" indicator. Nothing is emitted at startup, so the set must be reset
 * to empty whenever the session's CLI process restarts.
 */
export function isBackgroundTasksChangedMessage(msg: SDKMessage): msg is SDKBackgroundTasksChangedMessage {
  return msg.type === 'system' && 'subtype' in msg && msg.subtype === 'background_tasks_changed';
}

/**
 * Check if a message is an informational banner (SDK v0.3.178+). Emitted by the
 * loop for non-error status lines, hook feedback (e.g. a UserPromptSubmit or Stop
 * hook's block reason), and slash-command output. Carries plaintext `content`, a
 * render `level` ('info' | 'notice' | 'suggestion' | 'warning'), and an optional
 * `prevent_continuation` flag set when a hook stops the turn after this message.
 */
export function isInformationalMessage(msg: SDKMessage): msg is SDKInformationalMessage {
  return msg.type === 'system' && 'subtype' in msg && msg.subtype === 'informational';
}

/**
 * Check if a message is a partial/streaming assistant event (emitted when
 * `includePartialMessages` is on). Carries a raw Anthropic stream event in
 * `event` (e.g. `content_block_delta` with a `text_delta`) plus
 * `parent_tool_use_id` so subagent deltas can be told apart from the main turn.
 */
export function isPartialAssistantMessage(msg: SDKMessage): msg is SDKPartialAssistantMessage {
  return msg.type === 'stream_event';
}

/**
 * Check if a message marks a context-compaction boundary. Emitted when the SDK
 * summarizes earlier conversation to stay under the context limit;
 * `compact_metadata.trigger` distinguishes 'auto' from a manual `/compact`.
 */
export function isCompactBoundaryMessage(msg: SDKMessage): msg is SDKCompactBoundaryMessage {
  return msg.type === 'system' && 'subtype' in msg && msg.subtype === 'compact_boundary';
}

/**
 * Check if a message reports a model refusal the SDK recovered from by switching
 * to a fallback model. The turn CONTINUES on `fallback_model`, so this is not an
 * error — surface it so the model-badge swap (e.g. opus → sonnet) has a visible
 * explanation instead of silently changing the model under the user.
 */
export function isModelRefusalFallbackMessage(msg: SDKMessage): msg is SDKModelRefusalFallbackMessage {
  return msg.type === 'system' && 'subtype' in msg && msg.subtype === 'model_refusal_fallback';
}

/**
 * Check if a message reports a model refusal with NO fallback (SDK v0.3.195+).
 * The model declined and there is no model to retry on, so the turn ENDS with no
 * assistant output. Without surfacing this the turn dies silently — the
 * "Working…" indicator just stops. Carries a human-readable `content`.
 */
export function isModelRefusalNoFallbackMessage(msg: SDKMessage): msg is SDKModelRefusalNoFallbackMessage {
  return msg.type === 'system' && 'subtype' in msg && msg.subtype === 'model_refusal_no_fallback';
}

/**
 * Build a user-facing explanation for a no-fallback model refusal. Prefers the
 * SDK's human-readable `content`; falls back to a generic line when absent.
 */
export function describeModelRefusalNoFallback(msg: SDKModelRefusalNoFallbackMessage): string {
  const content = msg.content?.trim();
  return content || 'Claude declined to continue with this request. Try rephrasing it.';
}

/**
 * Map an assistant-message `error` category to a human-readable, actionable
 * message for the chat UI. An assistant message carries this field when the
 * turn aborts on an API/model failure (e.g. `overloaded` → HTTP 529 added in
 * SDK v0.3.161); without surfacing it the turn just stops with no explanation.
 *
 * Returns `undefined` for categories that already have dedicated handling so we
 * don't double-surface: `authentication_failed` is caught by the auth-teardown
 * path, and `max_output_tokens` by the result max-tokens path.
 */
export function describeAssistantError(error: SDKAssistantMessageError): string | undefined {
  switch (error) {
    case 'overloaded':
      return 'Claude is temporarily overloaded. Wait a moment, then send another message to retry.';
    case 'server_error':
      return 'Claude had a server error. Wait a moment, then send another message to retry.';
    case 'rate_limit':
      return 'Rate limited. Wait a moment, then send another message to continue.';
    case 'billing_error':
      return 'A billing error occurred. Check your Claude plan or billing settings, then retry.';
    case 'model_not_found':
      return 'The selected model is unavailable. Switch models in the chat header and retry.';
    case 'invalid_request':
      return 'The request was invalid and could not be processed.';
    case 'oauth_org_not_allowed':
      return 'Your organization is not permitted to use this Claude Code session.';
    case 'account_on_hold':
      return 'Your Claude account is on hold. Resolve it at claude.ai, then send another message.';
    case 'cloud_credential_error':
      return 'Claude could not use its cloud credentials. Re-authenticate your Claude Code session, then send another message.';
    case 'verification_required':
      return 'Your Claude account needs verification. Complete it at claude.ai, then send another message.';
    case 'unknown':
      return 'The response stopped due to an unexpected error. Send another message to retry.';
    case 'authentication_failed':
    case 'max_output_tokens':
      // Handled by dedicated paths in StreamingSessionService (auth teardown /
      // result max-tokens). Returning undefined avoids a duplicate banner.
      return undefined;
    default:
      // Forward-compat: a future SDK error category we don't map yet.
      return 'The response stopped due to an error. Send another message to retry.';
  }
}

/**
 * Banner text for each way Claude's query loop can end. Keyed over the whole
 * union so a reason added by an SDK bump fails to compile until someone
 * decides whether the user should hear about it.
 *
 * `null` means no banner: the turn finished normally, the user stopped it, or
 * another path already explains it.
 */
const TERMINAL_REASON_MESSAGES: Record<TerminalReason, string | null> = {
  completed: null,
  // The result's own max-turns check reports this with the turn count.
  max_turns: null,
  // The user's interrupt ends the stream here; they already know.
  aborted_streaming: null,
  // Claude Code stopped before the next API call because the turn was sent to
  // the background on purpose, not because anything failed.
  background_requested: null,
  aborted_tools: 'Response stopped: tool execution was aborted.',
  blocking_limit: 'Response stopped: rate limit reached. Send another message to continue.',
  rapid_refill_breaker: 'Response stopped: too many rapid requests. Please wait a moment.',
  hook_stopped: 'Response stopped by a hook.',
  stop_hook_prevented: 'Response stopped: a stop hook prevented continuation.',
  tool_deferred: 'Response paused: a tool is waiting for approval.',
  tool_deferred_unavailable: 'Response stopped: a tool needed approval that could not be requested. Send another message to retry.',
  prompt_too_long: 'Response stopped: the prompt exceeded the context limit.',
  image_error: 'Response stopped: an attached image could not be processed. Remove it and send again.',
  model_error: 'Response stopped due to a model error.',
  api_error: 'Response stopped due to an API error. Send another message to retry.',
  malformed_tool_use_exhausted: "Response stopped: Claude's tool call could not be read, even after a retry. Send another message to retry.",
  budget_exhausted: 'Response stopped: the spending limit for this session was reached.',
  five_hour_line_reached: 'Response stopped: the five-hour usage limit was reached. Wait for it to reset, then send another message.',
  structured_output_retry_exhausted: 'Response stopped: Claude could not produce output in the required format.',
  turn_setup_failed: 'Response stopped: the turn could not start. Send another message to retry.',
};

export function describeTerminalReason(reason: TerminalReason): string | undefined {
  // `?? undefined` also covers a reason newer than the installed type declarations.
  return TERMINAL_REASON_MESSAGES[reason] ?? undefined;
}

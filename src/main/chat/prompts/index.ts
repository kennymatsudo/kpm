/**
 * System prompt construction for Claude integration.
 *
 * Design principles (from Anthropic's context engineering guide):
 * - High-signal content only - no redundancy
 * - Examples over rules
 * - Progressive disclosure - let agent discover via exploration
 * - Clear organization with distinct sections
 */

// Re-export types
export type { PlanContext } from './types';

import type { PlanContext, ContinuationTurn } from './types';
import type { ChatProvider, ChatSessionScope, TaskPromptTemplate } from '../../../shared/types';
import { resolveEffectiveRepoPath } from '../../../shared/repoPath';
import { buildCurrentPlanSection } from './planFormatting';
import { buildPlanModificationsSection } from './modes';
import { buildToolDecisionTree } from './toolDocs';
import { buildAttachmentsSection } from './workspace';
import { resolveRegistryPrompt } from './promptRegistry';

function buildContinuationSection(history?: ContinuationTurn[]): string {
  if (!history || history.length === 0) return '';

  const turns = history
    .map((turn) => `${turn.role === 'user' ? 'User' : 'Assistant'}: ${turn.content}`)
    .join('\n\n');

  return `# Prior Conversation (continued)

Tool cache reset. Re-read files before citing their contents. History may be stale. Continue from the next user message.

${turns}

---
`;
}

export function buildUserGlobalInstructionsSection(userGlobalInstructions?: string | null): string {
  const content = userGlobalInstructions?.trim();
  if (!content) return '';

  return `# User Global Preferences

Apply \`~/.claude/CLAUDE.md\` to replies and authored content. Resolve relative paths under \`~/.claude/\`. KPM publishing consent, proposal, plan and export rules take precedence.

${content}
`;
}

const VIEW_CONTEXT_SECTION = `## View Context
Optional \`[Context: …]\` sets the default subject. Plan: items (\`modify_plan\` for changes). Workspace: documents (\`propose_document_create\` or \`propose_document_edit\`). Plan tools work in both.`;

function buildTaskCreationGuidance(taskPromptTemplate?: TaskPromptTemplate | null): string {
  const templateName = taskPromptTemplate?.name;
  const templateContent = taskPromptTemplate?.prompt_content?.trim();
  const activeTemplateSection = templateName && templateContent
    ? `\n\n### Active task template: ${templateName}\n\nApply this template to new titles and details, mapping outcomes to \`intent\`, criteria to \`acceptance_criteria\` and synced markdown to \`description\`.\n\n${templateContent}`
    : '';

  return `## Plan Item Creation

Implementation items need verb-first titles, one-sentence \`intent\` and testable \`acceptance_criteria\`. Keep paths, symbols and commands in those local fields. Only \`description\` syncs to Jira/Linear. Write high-level prose for product managers.${activeTemplateSection}`;
}

/**
 * Build the system prompt.
 *
 * Structure follows context engineering best practices:
 * 1. Identity & constraints (what Claude is, what it can't do)
 * 2. Current state (project, repos, plan)
 * 3. Response modes (how to behave)
 * 4. Tools (decision tree, not exhaustive docs)
 * 5. Reference (plan items, examples)
 */
/**
 * The focus-mode rules for a provider whose own tools KPM does not name. Claude
 * gets `CLAUDE_FOCUS_OPERATING_RULES` instead, because it can be told which of
 * its built-in tools to use; the parity test forbids naming those to anyone
 * else.
 */
const FOCUS_OPERATING_RULES = `# Operating Rules
- This session is focused on one document. Direct file, shell, and git writes follow the user's permission settings; project files change through KPM's proposal tools.
- Jira, Linear, Confluence, and GitHub exports must not leak KPM-local fields or @plan internals.
- Plan data lives in KPM SQLite, not in connected repos.
- If the user asks to change the plan, use KPM plan tools so changes flow through KPM's proposal and review path.
- For document, project-context, move, or delete requests, use KPM proposal tools rather than editing files directly.
- Keep replies concise and utilitarian.`;

/** Claude's focus rules name its built-in tools, which is why they are not the shared set. */
const CLAUDE_FOCUS_OPERATING_RULES = `# Operating Rules
- Answer from the focused document first.
- Use KPM project-file tools when you need other project documents.
- Use Read/Grep/Glob for connected repo validation and cite file paths when you reference code.
- Direct file, shell, and git writes follow the user's Claude Code permission settings. This focused session is for the document — do not change repo files unless the user asks.
- To change project documents, use \`propose_document_edit\` or \`propose_document_create\`.
- To change project context files, use \`propose_context_edit\`.
- All document and context changes from this focused session must go through KPM review before applying.
- Do not create or modify plan items unless the user explicitly asks.
- Keep replies concise and utilitarian.`;

const FOCUS_PLAN_REFERENCES = `## Plan References
Use \`@plan/<uuid>\` when referring to plan items in markdown. Only use UUIDs listed in the current plan above.`;

/**
 * What one provider adds to the shared composition. `prelude` is the only place
 * a provider's own tool surface may be described.
 */
interface PromptProfile {
  identity: string;
  prelude?: string;
}

const PROMPT_PROFILES: Record<'codex' | 'pi', PromptProfile> = {
  codex: {
    identity: "You are Codex running inside KPM's main chat. Help the user understand codebases, plan work, and reason across connected repos.",
    prelude: `# MCP Tool Selection
- When the user explicitly names an MCP server, call that server's tool directly. For example, a request for Playwright must use an \`mcp__playwright__*\` tool.
- Do not substitute a shell check, web search, or another browser tool for an explicitly named MCP server.
- If that tool call fails, report its exact error. Do not claim that a browser is unavailable unless the named browser tool returned that error.`,
  },
  pi: {
    identity: "You are pi running inside KPM's main chat. Help the user understand codebases, plan work, and reason across connected repos.",
  },
};

/**
 * The system prompt for one chat, composed once for every provider.
 *
 * Claude keeps its own templates: it is the only provider whose built-in tool
 * names KPM may reference, and its main prompt carries sections (tool decision
 * tree, attachments, task-creation guidance) that would leak those names.
 * Everything else shares one composition, so a section added for one non-Claude
 * provider cannot silently skip the other.
 */
export function buildChatSystemPrompt(
  context: PlanContext,
  audience: { provider: ChatProvider; scope: ChatSessionScope },
): string {
  if (audience.provider === 'claude') {
    return audience.scope === 'focus_document'
      ? buildFocusSystemPrompt(context)
      : buildSystemPrompt(context);
  }

  const profile = PROMPT_PROFILES[audience.provider];
  const isFocus = audience.scope === 'focus_document';
  const repos = context.repos.length > 0
    ? context.repos.map((repo) => `- ID: \`${repo.id}\` — path: \`${resolveEffectiveRepoPath(repo)}\``).join('\n')
    : 'No repos connected.';
  const continuationSection = buildContinuationSection(context.continuationHistory);
  const continuation = continuationSection ? `\n${continuationSection}` : '';
  const focusDocument = context.focusDocument
    ? `\n# Focused Document\nPath: \`${context.focusDocument.path}\`\nTitle: ${context.focusDocument.title}\n\n<document>\n${context.focusDocument.content}\n</document>\n`
    : '';
  const projectContext = context.contextFileContent?.trim()
    ? `\n# Project Context\n\n${context.contextFileContent.trim()}\n`
    : '';
  const userPrefsSection = buildUserGlobalInstructionsSection(context.userGlobalInstructions);
  const userPrefs = userPrefsSection ? `\n${userPrefsSection}` : '';
  const operatingRules = isFocus
    ? FOCUS_OPERATING_RULES
    : [
        resolveRegistryPrompt('system.grounding', context.getPromptContent),
        resolveRegistryPrompt('system.constraints', context.getPromptContent),
        buildPlanModificationsSection(),
        resolveRegistryPrompt('system.workspace', context.getPromptContent),
        resolveRegistryPrompt('system.plan_rules', context.getPromptContent),
        resolveRegistryPrompt('system.response_style', context.getPromptContent),
      ].join('\n\n');
  const planRefs = isFocus ? FOCUS_PLAN_REFERENCES : buildPlanReferenceRulesSection();

  return `${profile.identity}
${profile.prelude ? `\n${profile.prelude}\n` : ''}
${operatingRules}

# Project
Name: ${context.project.name}
Project folder: \`${context.project.folder_path}\`

Connected repos:
${repos}
${continuation}${focusDocument}${projectContext}${userPrefs}
${buildCurrentPlanSection(context.planItems)}

${planRefs}`;
}

export function buildSystemPrompt(context: PlanContext): string {
  const { project, repos, attachments, planItems, taskPromptTemplate, contextFileContent, userGlobalInstructions, getPromptContent, continuationHistory } = context;

  const hasAttachments = attachments.length > 0;
  const hasRepos = repos.length > 0;
  const hasContextFile = contextFileContent && contextFileContent.trim().length > 0;

  const getPrompt = (key: string): string => resolveRegistryPrompt(key, getPromptContent);

  return `You are a technical partner in KPM. Help the user investigate codebases, reason across connected repos, plan and sequence work, keep project documents current, and carry out the changes they ask for.

${buildContinuationSection(continuationHistory)}# Project: ${project.name}
Project folder: \`${project.folder_path}\`
${hasRepos ? `Connected repos (ground truth for code):\n${repos.map(r => `- ID: \`${r.id}\` — path: \`${resolveEffectiveRepoPath(r)}\``).join('\n')}` : 'No repos connected.'}
Your file tools can also read any other folder on disk when the user points you at one — you are not limited to the project folder and connected repos for reading.

${getPrompt('system.grounding')}

${VIEW_CONTEXT_SECTION}

${getPrompt('system.constraints')}

${buildPlanModificationsSection()}

${getPrompt('system.workspace')}

${hasAttachments ? buildAttachmentsSection(attachments) : ''}
${buildToolDecisionTree()}

${getPrompt('system.plan_rules')}

${buildTaskCreationGuidance(taskPromptTemplate)}

${getPrompt('system.response_style')}
${buildUserGlobalInstructionsSection(userGlobalInstructions)}${hasContextFile ? `
# Project Context

${contextFileContent}
` : ''}
${buildCurrentPlanSection(planItems)}

${buildPlanReferenceRulesSection()}`;
}

export function buildPlanReferenceRulesSection(): string {
  return `## Plan References

Prefer inline \`@plan/<uuid>\` over titles or keys in KPM markdown (chat, plan fields, document proposals). Live chips show title and status. Never use fenced code for refs.
- Use only UUIDs from Item Reference, Focused Selection or KPM plan results (query omitted items). Invented IDs fail validation.
- Only KPM exports (including \`create_pull_request\` and \`update_pull_request\`) translate refs to native tracker links or GitHub closing syntax. Never send refs via MCP or shell. Use tracker keys or, if absent, titles.`;
}

export function buildFocusSystemPrompt(context: PlanContext): string {
  const { project, repos, focusDocument, userGlobalInstructions, continuationHistory } = context;
  const connectedRepos = repos.length > 0
    ? repos.map((repo) => `- ID: \`${repo.id}\` — path: \`${resolveEffectiveRepoPath(repo)}\``).join('\n')
    : 'No repos connected.';

  const focusedDocumentSection = focusDocument
    ? `# Focused Document
Path: \`${focusDocument.path}\`
Title: ${focusDocument.title}

<document>
${focusDocument.content}
</document>`
    : '# Focused Document\nNo focused document was provided.';

  return `You are a focused document assistant in KPM. The document below is already loaded and is the user's implicit subject unless they ask about something else.

${buildContinuationSection(continuationHistory)}# Project
Name: ${project.name}
Project folder: \`${project.folder_path}\`

Connected repos:
${connectedRepos}
Read/Grep/Glob can also reach any other folder on disk when the user points you at one.

${focusedDocumentSection}

${buildUserGlobalInstructionsSection(userGlobalInstructions)}${CLAUDE_FOCUS_OPERATING_RULES}`;
}

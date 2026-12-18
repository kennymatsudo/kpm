/**
 * MCP tool documentation for system prompts.
 *
 * Design principle: Decision tree over exhaustive docs.
 * Tools are self-documenting via MCP; the system prompt guides when to use them.
 * Detailed action schemas live in tool descriptions, not here.
 */

/**
 * Tool decision tree - compact routing guide.
 */
export function buildToolDecisionTree(): string {
  return `## Tools

- Code: Grep/Glob/Read connected repos, never plan queries. Reserve Agent's \`explorer\` for broad simultaneous multi-repo searches.
- Git: \`git_read\` or read-only Bash git needs no write access. Use unsandboxed \`git_read\` for remote refs (\`fetch origin pull/123/head\`).
- GitHub: prefer KPM tools. Sandboxed \`gh\` failure doesn't establish lack of access. Without a number, \`find_pull_requests\` by branch, author (\`@me\`), state or text. Never scan numbers or match commits against PR heads.
- \`read_pull_request\` accepts URLs, #123 or numbers across repos. Enable \`includeDiff\` only for code questions, \`includeReviews\` for reviews, threads and comments, \`includeChecks\` for CI and merge readiness.
- Publishing requires the project grant. Try \`git_push\` (connected repo's current branch, never default/protected), then \`create_pull_request\` (draft default) or \`update_pull_request\` before suggesting manual push or gh commands. Bash may lack network or credentials.
- Use Edit/Write for repo \`.claude/\` config including symlinks like \`.agents/skills\` where Bash writes may fail.
- Query plans only for item, structure, status, blocker or tracker questions. Batch IDs with \`get_plan_items\`.
- Project documents: \`read_project_file\`, \`list_project_files\`. Without a path, search the project working directory by relevant terms or list with \`recursive: true\` and open matches.
- Propose via \`propose_document_create\`, \`propose_document_edit\`, \`propose_context_edit\` or \`modify_plan\`. For title, description, intent or criteria fetch the full item and call \`revise_work_brief\` with its current revision. Repository Scope uses \`set_repo_targets\`. Only propose \`delete_project_file\` on explicit request.
- Playbooks: \`read_config\` first for steps, version, providers, prompt keys and grammar. Submit complete playbooks via \`propose_config_change\`. Always reviewed even under auto-apply. Steps use prompt text, never skills.
- For existing outside branches, worktrees or PRs, \`propose_board_change\` (\`attach_worktree\` or \`link_pr\`) follows plan review settings. Check eligibility via \`list_worktrees\`.
- Use available tools for referenced external systems (Slack, GitHub, Linear) and report findings. Parallelize independent reads. Gather evidence before answering or acting.`;
}

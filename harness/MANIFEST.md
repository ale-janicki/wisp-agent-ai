# Harness manifest

What Wisp installs into a new user's `~/.claude`, and what it leaves out. Sources are real files only (no symlinks) in the author's harness and in the author's mini-agent kit. Placeholders rendered at install: `{{PERSONA_NAME}}`, `{{USER_NAME}}`, `{{BRAIN_DIR}}`, `{{LANGUAGE}}`, `{{WISP_DIR}}`, `{{TASKS_FILE}}` (the brain manifest's tasks file, else the profile's, else `{{BRAIN_DIR}}/pendencias.md`), `{{INDEX_FILE}}` (the manifest's index, `{{BRAIN_DIR}}/index.md` by default) and `{{SOUL_FILE}}` (the manifest's soul note; lines that mention it are dropped when the brain declares none). Blocks between `<!-- mac-only -->` and `<!-- /mac-only -->` are dropped on Windows.

## Included

| Source | Destination | Scrubbed |
|---|---|---|
| `kit/CLAUDE.md` + `harness/CLAUDE.md` (memory rules) | `claude-md-block.md` | Rewritten in English; persona, user, brain path and language became placeholders; markers `wisp:begin/end` added; dropped the marketing and finance routing, the fixed vault name, and the author's routing table |
| (new) | `settings.json` | Fragment with only `permissions` and `hooks`; hooks call `wisp hook` (`guard-secrets`, `guard-telegram`, `guard-destructive`, `guard-lessons`, `guard-agenda`, `guard-outbound`, `boot`, `recall`, `aprendizados`, `brain-commit`), never an interpreter. The six guards also run without this harness: the app and the bot pass them to every `claude` they start with `--settings`. Deny rules keep the agent out of the secrets folder; `permissions.ask` holds `mcp__wisp-email__email_send`, so sending mail always goes through Claude Code's own permission prompt (the app card or the Telegram buttons), which the agent cannot answer; the allow list names only the read tools of the email server, never `email_send`. `guard-outbound` blocks, best-effort, Bash that sends mail around the email tool; a deterrent for the agent, not a sandbox |
| `harness/agents/reader.md` | `agents/reader.md` | Owner and ecosystem name became `{{PERSONA_NAME}}'s harness` |
| `harness/agents/operator.md` | `agents/operator.md` | Same; dropped the engineering-standard path; owner became `{{USER_NAME}}` |
| `harness/agents/reviewer.md` | `agents/reviewer.md` | Same; dropped the pointer to the end-to-end reviewer |
| the author's persona-boot skill (`SKILL.md`) | `skills/brain-boot/SKILL.md` | Persona, brain path and language placeholders; loads pendências, index and conventions instead of the author's soul and memory notes; dropped the finance CLI, daily note and observation log |
| `harness/skills/save-to-brain/SKILL.md` | `skills/save-to-brain/SKILL.md` | Files into `{{BRAIN_DIR}}/arquivos/`; dropped the iCloud, PC-only, tax, company and chat-attachment specifics |
| `harness/commands/diagnose.md` | `commands/diagnose.md` | Owner became `{{USER_NAME}}`; dropped the author's stack-status tool, the plugin reference and the Portuguese trigger phrases |

## Soul and the persona block

`claude-md-block.md` is also the template of the soul: `wisp soul render` fills it (or the user's `~/Wisp/agente.md` when it exists), adds a "Tom" section from `soul.tone` and `soul.emojis` and a "Regras extras" section from `soul.extra`, and the app, the bot and the local engine inject that text. When `soul.source` is `wisp` or `both` (default `wisp`, or `assistant` when `~/.claude` is managed outside Wisp), `wisp harness sync` no longer writes this block into `~/.claude/CLAUDE.md` or `~/.codex/AGENTS.md`; everything else in this manifest is still installed. A block installed earlier stays until the user removes it.

## Excluded

| Item | Reason |
|---|---|
| The 122 linked skills and 12 linked hooks | Symlinks into another organisation's shared skills repository; not the author's to redistribute |
| `general/` skills of the other organisation's shared skills repository | NEEDS-ALE, not shipped: ask whether any may ship |
| `agents/reviewer-e2e.md` | Needs a browser tool and a login store; only used at commit time |
| `hooks/status-gate`, `hooks/vault-gate` and every other hook | Depend on the author's binaries and vault layout; Wisp has its own hooks |
| `commands/commit-push`, `check`, `e2e`, `e2e-video`, `repo-sync`, `run-migration`, `deploy-status`, `update-changelog`, `task-new`, `tasks`, `show-tasks`, `start`, `soul`, `open-code` | Coding workflow for developers |
| `commands/daily-start`, `me-avisa`, `topico`, `create-context` | Call the author's own binaries (calendar, mail, alerts, topic CLI) |
| `skills/marketeiro`, `skills/finance` and the kit's skills | Personal brand and finance data of the author; not generic |
| `harness/CLAUDE.md` routing table and behavioural rules | Names the author's notes, clients and binaries; only the memory rules were kept |
| `settings.json` of the source | Carries the author's model, plugins, statusline, hooks and permissions; only the fragment above ships |
| `bin/`, `coordination/`, `launchd/`, `systemd/`, `mailbox/`, `people.json`, `slack-as-ale.json`, `state/`, `tools/`, `projects/`, `workspace/` | Personal binaries, state and private data |

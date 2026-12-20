# conclave-kit

[繁體中文](README.md)｜English

A cross-vendor agent toolkit for Orca users: consolidates remaining quotas of Claude, Codex, and Antigravity, recommends task assignment based on quota, tracks dispatch effectiveness, and hands off work between agents. Orca spawns agents, manages workspaces, and dispatches; Conclave supplements the cross-vendor quotas and hand-offs that Orca lacks.

Early versions ran teams on herdr-core using shared boards; that part is being archived; see "Herdr board (archival transition)" at the end.

## Language

Set `CONCLAVE_LANG=en` or `CONCLAVE_LANG=zh-TW` to override the system language for the CLI and routing hook. The Orca sidebar defaults to the browser language. Use **中文 / EN** in the header to switch immediately and save your preference.

## Try the CLI

Recommended: macOS, Python 3.9 or above. Uses the Python standard library; dispatch record locks require POSIX. Run the following commands in the download directory; no need to start Herdr or log into an agent.

```sh
export PATH="$PWD/swarm:$PATH"   # this terminal only
swarm insights
swarm resume demo-123 --agent codex --dry-run
```

When using in other projects, return to that project's root directory. [Effectiveness reports and conversation hand-off](docs/insights.md) covers data retention, export, clearing, and optional `$swarm` skills.

## Installation and Removal

After downloading, choose one method in the repository root. Keep this repository; links will directly use its programs and skills.

| Command | Suitable scenario |
|---|---|
| `./setup install --cli-only` | Use only the terminal `swarm` |
| `./setup install` | Installs CLI and Skill by default. Explicitly invoke `$swarm` in supported conversations |
| `./setup install --global` | Also adds natural-language hand-off preferences to user rules of Codex, Claude Code, and Gemini |
| `./setup install --hooks` | Also adds the per-turn routing hook, so the sidebar's "Who did the work" and "Token usage" have data |
| `./setup install --budget` | Optional: also adds the session-budget reminder hook (see below) |

The CLI link is at `~/.local/bin/swarm`. If the shell cannot find the command, add `export PATH="$HOME/.local/bin:$PATH"` to your shell config. Skill links are at `~/.agents/skills/swarm` and `~/.claude/skills/swarm`. After installation, open a new conversation; skill display varies by host.

```sh
swarm install --status            # check links, rules and PATH
swarm install --global --dry-run  # preview global mode
swarm install --global           # add global preferences
swarm uninstall --global         # remove global preferences only
swarm uninstall --hooks          # remove the routing hook only
swarm uninstall                  # remove links, rules and hooks the installer created
```

Global mode adds a marker block to `~/.codex/AGENTS.md`, `~/.claude/CLAUDE.md`, and `~/.gemini/GEMINI.md`. When an explicit hand-off request like "hand over to agy to continue" is encountered, agents reading the rules are instructed to prioritize Conclave. This is a prompt rule and cannot guarantee all hosts trigger it first. Asking about quotas, discussing features, or requesting reviews does not trigger it. Hand-off supports regular terminals, tmux, Herdr, and Orca; requires an approved model. See [hand-off process](docs/insights.md).

`--budget` is optional. For each host whose config folder exists (Claude Code, Codex, Gemini CLI) it appends one `swarm/session-budget` entry to the same hook list `--hooks` uses (Gemini CLI only when a `gemini` command is found, since Google moved most accounts to Antigravity CLI). For Antigravity CLI (`agy`) it adds a `conclave-session-budget` group to `~/.gemini/config/hooks.json` on `PreInvocation` (agy has no per-prompt event, so it checks before each model call and speaks once per stage), leaving other tools' groups alone. The script only reads the local session log (the `.jsonl` for Claude Code and Codex, the chat file for Gemini CLI; Claude Code is summed from each reply's usage, Gemini from each reply's `tokens.total`); when a session's cumulative tokens reach 30M, 60M or 100M, or it runs past 3 or 6 hours, it reminds the agent once per step to wrap up (update the progress file, `swarm checkpoint`) and suggests you start a fresh session. It never launches an agent or takes over. Tune it with `SESSION_BUDGET_MTOKENS` (default `30,60,100`) and `SESSION_BUDGET_HOURS` (default `3,6`). It creates no CLI links and runs the script inside this checkout, so keep the checkout. `./setup uninstall --budget` removes only that entry. Codex asks you to approve a new hook under `/hooks` the first time.
`--hooks` adds a per-turn `agent-route hook` call for each host whose config folder exists: Claude Code's `~/.claude/settings.json` (UserPromptSubmit), Codex's `~/.codex/hooks.json` (UserPromptSubmit) and Gemini CLI's `~/.gemini/settings.json` (BeforeAgent). The new entry goes last and existing hooks are left alone; hosts that already have an agent-route hook are skipped. The original file is backed up first, and uninstalling removes only the entry the installer added. Codex asks you to trust the new hook the first time it runs. The hook only records routing suggestions and never starts an agent.

All installation and removal commands accept `--dry-run`. Repeated installation only fills missing items. Existing links with the same target will not be taken over; name conflicts or edited rule blocks will stop. Installation records and pre-change rule backups are stored in `~/.config/conclave-kit/installer/`; please keep them safe. Uninstallation keeps backups, tasks, hand-offs, and other settings. You can also use `./setup uninstall`.

## Hand-off and Resume via SSH

Run in the same project root directory. When tmux 3.2+ is installed, ordinary SSH connections create independent tmux sessions in the background by default. Enter a summary and select a model as prompted. After disconnecting, you can log back into the same account and resume with the hand-off key.

```sh
swarm handoff agy --via tmux
swarm handoff list
swarm handoff attach KEY
```

Use `--via terminal` to operate directly in the current terminal, or specify `--via herdr` or `--via orca`. See [Environment recognition and reconnection](docs/insights.md#環境辨識與重連).

## Orca Sidebar

`swarm/orca-panel/` is an Orca plugin that shows three tabs in the right sidebar:

- **Overview**: Agent activity for this project and other projects, latest reply summaries, and timelines of hand-offs, checkpoints, and dispatches. It also shows "Who did the work" and "Token usage": over the last 7 or 30 days, how many times each agent received, executed and reviewed work, whether each case was verified against Orca, and how many tokens the main conversation and each dispatch used (read from local records of Claude Code, Codex, OpenCode 2 and Kilo). Live Codex and Claude Code cards also show the current session's size against the wrap-up thresholds (computed read-only by `swarm/session-budget --report`; the transcript is matched by working folder, so it is an estimate).
- **Dispatch**: Dispatch recommendations for four roles, free and backup candidates, effectiveness over the last 30 days.
- **Quota**: Remaining quotas and reset countdowns for the three vendors.

```sh
orca plugin validate swarm/orca-panel --json   # check before installing
orca plugin install ./swarm/orca-panel          # later upgrades: orca plugin update local.conclave-route
```

Permissions and data scope: see [Dispatch policy](docs/agent-route.md#orca-右側欄).

## Check Quotas Before Dispatch

Run `swarm route recommend tests large --backend orca` in the project directory to preview work distribution, and `swarm/usage` to view remaining quotas for each vendor. Neither starts agents. See [Dispatch policy, case closure review, and Orca sidebar](docs/agent-route.md).

## Claude Usage Source

Claude has no public interface to query quotas directly; `swarm/usage` and the quota page read data from the Claude Code status bar. Running `swarm statusline enable` changes the status bar to first pass through `swarm/statusline-tap`, which records usage then displays your original status bar as usual. `swarm statusline disable` restores it; settings before the change are backed up at `~/.config/conclave-kit/statusline/<settings ID>/settings.json.before`.

## Structure

- `setup`: Checks environment (equals `./swarm/swarm doctor`)
- `swarm/swarm`: Main entry point; commonly used `usage`, `route`, `insights`, `handoff`, `checkpoint`, `resume`, `install`; remaining board commands belong to the transition period
- `swarm/agent_route.py`: Project-level scheduling for `swarm route`
- `swarm/agent-route`: Global scheduling hook, linked by `swarm install` to `~/.local/bin/agent-route`
- `swarm/insights.py`, `swarm/handoff.py`, `swarm/continuation.py`: Effectiveness statistics and hand-off
- `swarm/usage`: Quota aggregation for the three vendors
- `swarm/orca-panel/`: Orca sidebar plugin
- `swarm/statusline-tap`: Claude status-bar tap; the quota page depends on it
- `swarm/RULES.md`, `swarm/roles/`, `swarm/MODELS.md`: Member rules, role descriptions, model applicability
- `skills/swarm/`: `$swarm` hand-off skill
- `legacy/`: Archived Herdr board panels, web board, team templates, and old planning documents

## Herdr board (archival transition)

The earlier team mode on herdr-core (a shared board with PM, implementer and reviewer roles) still works but is being archived; see [docs/archival-plan.md](docs/archival-plan.md). Its setup and board protocol are documented in the [Traditional Chinese README](README.md#herdr-看板封存過渡期). The web board is for trusted local use only; see [SECURITY.md](SECURITY.md).

## Acknowledgements and license

The early board concept and parts of the code (the board commands in `swarm/swarm`, and `legacy/herdr-mod`) are adapted from [MomoChenisMe/herdr-swarm-kit](https://github.com/MomoChenisMe/herdr-swarm-kit), released under the MIT license. The original copyright notice is kept in [LICENSE](LICENSE).

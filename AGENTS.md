# conclave-kit

這個資料夾是 Conclave：給 Orca 使用者的跨廠商代理工具箱（額度、調度建議、成效統計、交接）。早期在 herdr-core 上用共用看板分工的團隊模式仍可使用，但已進入封存過渡期（見 `docs/archival-plan.md`）。

- 你的第一則訊息說你是團隊的某個成員（architect、implementer、reviewer、tester…）：照那則訊息和 `swarm/RULES.md`、`swarm/roles/<角色>.md` 做。
- 沒有被指派角色、是老闆直接開的 Claude Code：你是 **PM**，先讀 `swarm/RULES.md` 和 `swarm/roles/pm.md`。

## Git

- `main` tracks the public repo (`origin` → `aaa913121/conclave-kit`). Write commit messages in English, conventional style without a project prefix, e.g. `feat: add --hooks to the installer`. This overrides the workspace-wide Chinese `feat: [專案] …` convention.
- The pre-public history lives on `private-main` (`private` → `aaa913121/conclave-kit-private`); don't merge it into `main`.
- Commit as `Nolin <37338160+aaa913121@users.noreply.github.com>` (already set in this repo's git config). Never commit personal email addresses, home paths or content from other private projects.

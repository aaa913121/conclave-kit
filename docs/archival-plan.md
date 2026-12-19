# Conclave-kit 重疊功能逐步封存規劃

> 狀態：草案（2026-12-18）。**目前尚未移動或刪除任何既有檔案**，待確認後再分階段執行。

## 一、背景與定調

在 Orca 原生具備多代理編排（`/orchestration`：Run、Task、Dispatch、worktree 隔離、收件匣與喚醒）、管理帳號（`orca account`）及內建瀏覽器控制後，搭配本機直連的免費／低風險 CLI（`opencode2`、`kilo`、`freebuff`、`kiro`、`copilot`），原本為 **Herdr 看板** 與 **OmniRoute 代理轉發** 設計的部分已明顯重疊。

拿掉重疊層後，`conclave-kit` 的核心定位收斂為 **「Orca 之上的個人治理與決策層」**：

1. **三家訂閱額度聚合**（`swarm/usage`）：彙整 Claude、Codex、Antigravity (`agy`) 的剩餘百分比與重置時間。
2. **額度 × 隱私 × 職能選角與防呆治理**（`swarm/agent_route.py`、`swarm/orca-panel/`）：推薦主責／複核／驗證，並檢查免費代理池是否鎖定免費模型、避免誤扣付費金鑰。
3. **跨模型／跨環境濃縮交接與續作**（`swarm/continuation.py`、`swarm/handoff.py`、`swarm/handoff_local.py`、`skills/swarm/SKILL.md`）：透過 `checkpoint` / `handoff` / `resume` 單向換手。
4. **專案級驗收成效統計**（`swarm/insights.py`、`docs/insights.md`）：統計一次通過率、返工率與耗時，並回饋同級排序。
5. **跨家 Skills / MCP 盤點與啟停**（`swarm/skill_store.py`、`server/inventory.py`）。
6. **跨家規則同步與安裝器**（`swarm/installer.py`、`swarm/RULES.md`、`swarm/MODELS.md`、`swarm/roles/`）。

---

## 二、保留與封存清單

### 保留核心（Core）

- `swarm/usage`
- `swarm/agent_route.py`
- `swarm/insights.py`
- `swarm/orca-panel/`
- `swarm/continuation.py`、`swarm/handoff.py`、`swarm/handoff_local.py`
- `skills/swarm/SKILL.md`、`swarm/skill_store.py`
- `swarm/statusline-tap`（Claude 狀態列用量來源，額度頁依賴）
- `swarm/installer.py`、`swarm/RULES.md`、`swarm/MODELS.md`、`swarm/roles/`
- `docs/agent-route.md`、`docs/insights.md`、`docs/archival-plan.md`

### 封存對象（重疊 Herdr 看板與 OmniRoute）

- `swarm/herdr-mod/`（Herdr 側欄面板）
- `server/server.py`、`web/index.html`（網頁版看板與 mock UI）
- `teams/*.json`（`backend.json`、`laravel.json`、`web.json`）
- `docs/omniroute-draft.md`、`docs/orca-integration.md`、`docs/orca-p0.md`
- `docs/swarm-board.png`、`docs/swarm-board-empty.png`、`docs/swarm-board-approval.png`、`docs/swarm-board-message.png`（2026-12-20 已刪除：畫面含私人專案內容，公開版不收；原檔留在 tag `archive/herdr-swarm-v1`）
- `swarm/swarm` 內的 `omniroute_probe()` 及 Herdr 看板指令（`init`、`up`、`add`、`post`、`read`、`wait`、`watch`、`status`、`kill`、`reset`、`pm`、`start`、`adopt`、`task`、`reopen`、`set`、`register`、`statusline`、`doctor`）

---

## 三、三階段逐步封存步驟

### Phase 1：止血與對齊（零破壞）

- **工作內容**：
  1. ✅ 統一 `agent-route` 來源（2026-12-19）。核對後確認兩者是不同工具，不是同一檔的新舊版：
     - `swarm/agent-route`：全域調度 hook（`hook`、`pool`、`begin AGENT ROLE SIZE`），原本只存在 `~/.local/bin`，已原樣收進 repo，改由 `swarm install` 建 symlink 管理。
     - `swarm/agent_route.py`：`swarm route` 的專案層級引擎（`recommend`、`begin ROLE SIZE`），維持不變。
     - 兩者合併為單一引擎留待 Phase 3 評估；資料目錄與 `begin` 參數格式不同，不能直接互換。
  2. ✅ 移除 `omniroute_probe()`（2026-12-19）。實際呼叫點是 `swarm models`，不是 `doctor`；唯一讀取方是已封存的 Herdr 面板，欄位缺少時會安全略過。
  3. ✅ README 改以 Orca 為主（2026-12-19），Herdr 內容收進「Herdr 看板（封存過渡期）」一節；`AGENTS.md`（`CLAUDE.md`、`GEMINI.md` 為其 symlink）同步更新；`docs/agent-route.md` 的 Orca 側欄說明改為目前的 trusted-worker 權限與資料範圍。
- **驗證指令**：
  ```sh
  python3 -m unittest discover -s swarm/tests -p 'test_*.py'
  swarm route recommend code normal --backend orca --json
  swarm handoff list
  ```

### Phase 2：打 Tag 備份並移入 `legacy/` 隔離

- **工作內容**：
  1. 在目前乾淨提交點建立 git tag：`git tag archive/herdr-swarm-v1`（保留完整歷史與還原點）。
  2. 將 `server/inventory.py` 移至 `swarm/inventory.py`（若日後搬進 Orca 外掛或保留 CLI 盤點可直接共用）。
  3. 建立 `legacy/` 目錄，將上述封存對象（`swarm/herdr-mod/`、`server/server.py`、`web/index.html`、`swarm/statusline-tap`、`teams/`、`docs/omniroute-draft.md`、`docs/orca-integration.md`、`docs/orca-p0.md`、`docs/swarm-board*.png`）移入 `legacy/`；調整或封存依賴舊 Herdr 看板的 `swarm/tests/test_pm.py`。
  4. 確認 `swarm/orca-panel` 測試與核心 CLI 測試無依賴 `legacy/`。
- **驗證指令**：
  ```sh
  python3 -m unittest swarm/tests/test_route.py swarm/tests/test_handoff.py swarm/tests/test_insights.py swarm/tests/test_installer.py swarm/tests/test_skills.py swarm/tests/test_claude_usage.py
  orca plugin validate swarm/orca-panel --json
  orca plugin test swarm/orca-panel --json
  orca plugin check swarm/orca-panel --json
  ```

> **執行紀錄（2026-12-19）**：已完成，與原規劃有三處調整。
> - `swarm/statusline-tap` **保留在核心**：目前 Claude 狀態列實際串接它，Orca 面板額度頁的 Claude 用量也靠它寫入，封存會讓兩者失效。
> - `server/inventory.py` 隨 `server.py` 一起移到 `legacy/server/`：核心沒有任何程式使用它（技能盤點已由 `swarm/skill_store.py` 負責），而 `server.py` 需要它。
> - `swarm/tests/test_pm.py` 保留：它只測 `swarm/swarm` 內仍存在的程式，沒有依賴 `legacy/`，等第三階段移除 Herdr 指令時一起刪。
> - `swarm/swarm` 的面板同步與 `swarm up` 改讀 `legacy/` 路徑，過渡期 Herdr 指令仍可用。

### Phase 3：主入口瘦身與最終清理

- **工作內容**：
  1. 將超過 1,500 行的 `swarm/swarm` 拆掉 `hc` / Herdr 看板子指令，瘦身為約 100 行的輕量分派入口（只保留 `route`、`handoff`、`checkpoint`、`resume`、`insights`、`install`、`usage`、`doctor` 精簡版）。
  2. 實際在 Orca 流程中穩定運行 1–2 週，確認完全無誤後刪除 `legacy/` 目錄（日後若要找回舊版，可隨時從 `archive/herdr-swarm-v1` tag 檢出）。
- **驗證指令**：
  ```sh
  python3 -m unittest discover -s swarm/tests -p 'test_*.py'
  swarm route recommend code normal --backend orca --json
  swarm insights --json
  swarm handoff list
  orca plugin test swarm/orca-panel --json
  ```

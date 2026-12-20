# Conclave 調度

`swarm route` 只做分工建議與回報查核。它不建立 Run、不開代理、不發送提示、不切換帳號，也不修改 OmniRoute。沒有安裝全域 agent-route 也能使用。全域 `agent-route`（每輪 hook 使用）的原始碼在 `swarm/agent-route`，由 `swarm install` 建立 `~/.local/bin/agent-route` symlink；`swarm install --hooks` 會在 Claude Code、Codex、Gemini CLI 的設定加入每輪 hook，`swarm uninstall` 會一併移除連結與安裝器加入的 hook；手動加的 hook 要自行移除。以下指令在目標專案根目錄執行；未安裝 swarm 時改用本專案的 swarm/swarm 絕對路徑。

## 語言

CLI 與調度 hook 預設依系統語言顯示，可設定 `CONCLAVE_LANG=zh-TW` 或 `CONCLAVE_LANG=en` 指定語言。Orca 側欄預設跟隨瀏覽器語言，點選頂端的 **中文 / EN** 即可切換並記住選擇。

## 先預覽

```sh
swarm route recommend code large
swarm route recommend tests large --backend orca --refresh
swarm route recommend docs small --backend orca --public --json
```

- 第一個參數為職能，可選 code、architecture、design、story、docs、visual、video、tests、review。第二個為 small、normal（預設）、large 或 critical。前兩種只選主責，large 再找獨立複核，critical 最多三位。缺額表示需要 PM 處理。
- 預設 Herdr 依 [MODELS.md](../swarm/MODELS.md) 限定角色，Claude 開發、Codex 複核或產圖、agy 測試。Orca 模式依本機整合草案排除 Claude，代號 agy 對應 Orca 的 antigravity。Orca 離線且無有效清單時不派給 Herdr。安裝清單十分鐘後重查，失聯時最多採用一小時內快取。--refresh 強制嘗試重查。
- 額度讀取沿用 swarm/usage 的本機快取與近期 Codex 用量事件。只取半小時內、尚未過重置時間的已知窗口，列出剩餘百分比。agy 只讀 Gemini Models 群組。全域 `agent-route` 的第三個代理就是 agy（取代已停用的 Gemini CLI），可用與否看 `agy` 指令是否存在；舊的 `hook gemini` 設定仍可呼叫，不會報錯。未知不列入直接訂閱候選。最低剩餘 ≤5% 停用，不足 20% 僅保留給 critical。20%、40%、70% 為排序分界，節用窗口全部將在半小時內重置時提高一級。同級參考專案內同職能的通過與返工紀錄、職能順序和耗時。
- 預設私有。--public 僅用於確定公開且無敏感內容的小修、文件、測試草稿及初審。此時才優先考慮已啟用且符合規則的免費或本機模型。候選不代表已登入、目前仍免費或還有額度。先核對執行環境、模型及權限，無法鎖定模型就跳過。工作樹不是安全沙箱，請勿讓免費服務接觸未公開程式碼。
- 有需要時，將信任的候選登記於 `~/.config/conclave-kit/route/pool.json`。沒有這個檔且未另設 CONCLAVE_CONFIG 時會沿用本機 `~/.local/share/agent-route/pool.json`。以代理 ID 為鍵，範例如下。請用實際的固定模型取代範例，確認後才啟用。OpenCode 2 與 Kilo 會另外核對本機預設模型、付費來源封鎖及專案覆寫。

```json
{
  "example": {
    "enabled": false,
    "cost": "local",
    "model": "local/example",
    "roles": ["docs", "tests"]
  }
}
```

## 免費模型（公開低風險）

免費候選只接公開、低風險的工作，例如測試草稿、翻譯、初步審查。私有專案不要讓它們直接進入工作目錄，請另建一個只放公開材料的資料夾加進 Orca（例如 `~/Documents/Projects/agent-sandbox`），把題目整理成獨立說明後放在那裡，派工時用 `--worktree path:<該資料夾>`。題目可以取材自自己的專案概念，是否接受由各人決定，但不要附上未公開的程式碼、資料或對話。

啟用前請先完成以下設定，並用列出的指令自行確認。這些指令只查本機設定和模型清單，不會呼叫推理。

**OpenCode 2（`opencode2`）**

`~/.config/opencode/opencode.json` 固定免費模型，並封鎖付費供應商。只要環境變數有 `OPENAI_API_KEY`、`GEMINI_API_KEY` 這類金鑰，OpenCode 就會自動載入對應的付費供應商，所以這一步不能省略：

```json
{
  "model": "opencode/deepseek-v4.1-flash-free",
  "policies": [
    { "action": "provider.use", "resource": "anthropic", "effect": "deny" },
    { "action": "provider.use", "resource": "openai", "effect": "deny" },
    { "action": "provider.use", "resource": "google", "effect": "deny" }
  ]
}
```

確認：`opencode2 models` 只能出現 `opencode/` 開頭、名稱以 `-free` 結尾的模型（`big-pickle` 除外）。`opencode2 debug config` 要看得到上面的 `policies`。專案目錄裡如果有 `opencode.json`，會覆寫這些設定，要一併檢查。

**Kilo（`kilo`）**

`~/.config/kilo/kilo.jsonc` 的主模型和小模型都要設成免費路由，並停用付費供應商：

```jsonc
{
  "model": "kilo/kilo-auto/free",
  "small_model": "kilo/kilo-auto/free",
  "disabled_providers": ["anthropic", "openai", "google"]
}
```

確認：`kilo models` 只能出現 `kilo/` 開頭的模型，`kilo auth list` 的 Credentials 應為 0。Kilo 閘道本身也有付費模型，所以小模型和主模型都必須固定為 `kilo-auto/free`。登入 Kilo 帳號並儲值後，請重新評估。

**Cursor（`cursor`）**

只有確認 Free 方案可以使用 `composer-2.5` 時才啟用。如果 Orca 回報 `Upgrade your plan to continue`，代表這個方案不能用，請停止 worker 並用 `fail … quota` 登記，不要重試。

Orca 派工時，OpenCode 2 和 Kilo 都不接受 `--model`，只能使用設定檔裡的模型。因此上面的設定檔就是唯一的鎖定方式；派工前請重新執行確認指令，確定設定沒有被改動。

完成以上確認後，再把 `pool.json` 對應項目設為 `enabled: true`，並在 `note` 寫下核對日期。安裝 Conclave 不會自動修改這些設定檔，請自行確認上面每一步都已完成。

## 需要追蹤時

```sh
swarm route begin tests large --backend orca
swarm route status
swarm route show ID --json
swarm route done ID agy pass --review codex --dispatch ACTUAL_DISPATCH_ID
swarm route verify ID
swarm route stats
```

將 ID 換成 begin 所列編號。recommend 僅預覽，begin 才記錄建議。由 PM 自行核准與實際派工。done 只填實際執行者，結果選 pass、partial、failed、untested。--review 填另一位實際複核者、self 或 none。返工加 --rework。每筆 Orca 派工各附一次 --dispatch，請勿填測試字串。verify 只核對本機最近 100 筆的 Dispatch ID、任務及狀態，沒有找到或無法查詢時均屬未核實。它不能證明驗收品質、實際扣款或最終使用的模型。

若前一份工作已確認停止、進度已保存，才執行 `swarm route fail ID AGENT quota --dispatch ACTUAL_DISPATCH_ID`。額度失敗冷卻 60 分鐘，error 或 quality 冷卻 15 分鐘。只在原候選、相同模型與同類來源中重新檢查下一順位。沒有可用者就停下，不自動重派。若要更換成本類別，請另行決策。Herdr 不使用 --dispatch。

紀錄存在 `$CONCLAVE_CONFIG/route`（預設 ~/.config/conclave-kit/route），按執行時所在目錄的實體路徑分開。各專案共用代理冷卻與 Orca 安裝清單。stats 統計近 30 天的自報嘗試，含等待時間，排除 untested。歷史不會自動刪除。既有全域 hook 的編號和 Conclave 編號分開使用，不要重複派工。

## Orca 右側欄

[Conclave](../swarm/orca-panel/orca-plugin.json) 是 Orca 外掛（`local.conclave-route`），以 trusted-worker 執行：Worker 是在 Orca 主機上以你的帳號執行的 Node.js 程序。它要求兩項權限：`workspace:read`（讀取專案、工作區與終端機狀態）和 `agent:read`（代理狀態變更通知）。安裝前可執行 `orca plugin inspect ./swarm/orca-panel --json` 檢查。

Worker 只執行唯讀指令：`swarm/usage --json`、`swarm route recommend|status`、`swarm insights --json`、`swarm handoff list`、`swarm resume --list`，`agent-route history --days 30 --verify`（全域調度紀錄，並用派工 ID 對照 Orca 最近 100 筆派工），以及 `orca agent list --json`。它不啟動代理、不送提示、不修改檔案。

總覽首頁的「誰在做事」讀取全域調度紀錄（`~/.local/state/agent-route/`，保留 30 天）。只有結案回報（`agent-route done`）才算實際執行；只有建議、沒有結案的紀錄另列為未結案，不計入任何代理。紀錄只含專案資料夾名稱、職能與大小，不含對話內容。

「Token 消耗」讀本機對話紀錄計算用量：主對話以 hook 記下的 session ID 定位 Claude Code 或 Codex 的紀錄檔，取這次請求到同一對話下一次請求之間的用量；派工以 Orca 派工 ID 找出 worker 的對話紀錄，取整段用量；OpenCode 2 與 Kilo 的 worker 改讀各自的本機資料庫（`~/.local/share/opencode/opencode.db`、`~/.local/share/kilo/kilo.db`，唯讀），並附上工具自報的費用。只輸出數字，已結束的回合快取在 `tokens.json`。2026-12-19 之前的紀錄沒有 session ID，其他機器上的 worker 與 Cursor 這類不留本機用量的工具也沒有紀錄，這些都不計入，面板會標示有資料的筆數。代理狀態變更時會自動更新，也可按重新整理。

「調度」分頁的進階區仍可貼上 `recommend` 或 `show` 的 `--json` 輸出做離線檢視，例如 `swarm route recommend tests large --backend orca --json | pbcopy`。

測試可在本專案執行 `python3 -B -m unittest discover -s swarm/tests`。Orca 外掛的離線檢查使用 `orca plugin validate`、`orca plugin test`、`orca plugin check` 加上目錄 swarm/orca-panel 和 --json。後兩者會在本機執行外掛程式，只對信任的程式使用。

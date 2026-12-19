# Conclave 整合 Orca 的第一版規劃

草案，2026-12-17。以下 `swarm orca` 與聊天捷徑尚未實作。首要驗收情境是用 Codex 帶隊、關閉對話、在同一專案重開後找回進度，全程不啟動 Claude。

## 使用流程

| 場景 | 提案入口 | 預期結果 |
| --- | --- | --- |
| 首次設定 | `swarm orca init --pm codex` | 檢查本機依賴，記住此專案的 PM 與允許使用的 agent，不派工 |
| 在 Orca 對話交辦 | `/swarm 開發戰鬥系統` | 目前的 PM 確認目標、分工和驗收方式，建立一次 Run |
| 查進度 | `swarm orca status` 或 `/swarm 狀態` | 列出目標、角色、執行中與卡住的工作、待決事項和驗收證據 |
| 重開對話 | `/swarm 繼續` | 先查詢，再由目前的 PM 續接指定 Run，摘要下一步 |
| 改用 agy | `swarm orca pm agy` | 只改下次啟動偏好，保留現任 PM 與工作 |

聊天入口用一份薄的 Skill 解讀意圖。各宿主先驗證能否註冊斜線指令，未支援時接受「用 swarm 繼續」。第一版從 Orca 內既有的 PM 對話操作，普通 shell 可查狀態。偏好與目前 agent 不同時顯示差異，不暗中另開 PM。

## 分工與相容性

- Orca 管理 Run、Task、Dispatch、收件匣、喚醒、決策與 worker 生命週期。Conclave 管理專案偏好、角色範本、派工範圍、續接索引與驗收摘要。每個任務只有一個後端，不同步兩套看板。
- 保留既有裸 `swarm`、`pm`、`init`、`up`、`status` 和 Herdr 面板。現有 `cmd_pm` 在切換時可能結束舊對話，Orca 路徑不可直接呼叫。新子命令在連線 Herdr 前分流，Orca 離線也不回退到 Herdr。
- 建議在 `swarm/swarm` 只加入口，另以 `swarm/orca_backend.py` 封裝 CLI、`swarm/orca_state.py` 管理索引。沿用 CONFIG，在 `orca/` 下以本機環境、專案實體路徑與工作區識別分隔。採鎖與原子寫入，保存版本、PM 偏好、允許清單、Run ID、最近操作與必要的請求 ID。避免儲存完整對話、憑證或第二份任務狀態。
- 先做 Orca 專用角色說明。現有 `swarm/roles/pm.md`、`swarm/MODELS.md` 和 `teams/web.json` 含 Claude 指派、看板貼文與模型設定。先抽出職責與驗收條件，移除 Herdr 指令，明確指定各角色可改檔案。禁止直接沿用 Claude 的 model 或宣稱其他 agent 有相同的唯讀限制。
- 建議預設 Codex 協調及開發，agy 通過驗證後負責 QA，亦可選為 PM。明確排除 Claude，包括選配角色及故障備援。找不到適合人選就列出缺口。原有安裝、付款、刪除和發布授權規則持續適用。

## 續接與失敗處理

本機 Orca 1.4.311 的 CLI 查詢確認有以下操作。各次呼叫使用同一 Orca 執行檔，明確指定 `--environment local --json`，解析成功與錯誤回應。不可把 Codex session ID 當作 Run ID。

1. 查 `run-current`、本機索引與 `run-show --id ID`。歸屬無法確認時不列出其他專案的目標。只在已確認屬於本工作區的候選中選擇。單純「繼續」找不到工作時不新建。
2. 查 `task-list --run ID`、`worker-list --run ID` 和可讀的決策、訊息。狀態查詢不消耗未讀訊息，不呼叫 `run-use`。權限不足或資料不完整時標示未知。
3. 已綁定目標就沿用。需要恢復時先確認原協調者與目前綁定。依 CLI 說明，`run-use --id ID` 會解除呼叫者其他 Run 的綁定。若有其他綁定、現任 PM 仍活躍或狀態不明，列出影響，等使用者明確選擇。禁止自動使用 `--takeover-legacy`。續接後重查綁定與在途工作。
4. 只有新目標才走 `run-create`。派工前記錄意圖，保存回執並遵循 Orca 的 next 指示。回執遺失時先核對既有工作，依 CLI 指示使用原請求 ID 復原。禁止因逾時或沉默而重派、停止或宣告完成。
5. 收到 worker 回報後由 PM 核對證據。測試執行成功仍可能發現缺陷，修復與後續發布須看實際結果。第一版不提供批次關閉或刪除工作區的 down 指令。

## 開發與驗收順序

| 階段 | 交付 | 通過條件 |
| --- | --- | --- |
| 0　驗證宿主 | 隔離測試專案，分別記錄 Codex、agy 的 Orca agent ID、協調者識別、喚醒與續接結果 | 用一個唯讀 worker 回報固定字串。重開同一 PM、另開新 PM、跨 agent 接手分開測試。比較前後 Run、Task、Dispatch ID 與訊息到達位置 |
| 1　唯讀 CLI | `doctor`、`status`、`status --json` 與模擬回應測試 | 無 Herdr 可用時仍能查詢。涵蓋未綁定、多 Run、不同工作區、離線與未知格式。查詢前後綁定及未讀數不變 |
| 2　最小操作流程 | `init`、單一目標、單一 worker、`resume` 與聊天 Skill | 連續兩次繼續、兩個對話同時操作、建立後中斷皆無重複派工。其他 Run 維持綁定，啟動紀錄無 Claude |
| 3　團隊與切換 | Orca 專用 web 範本、PM 偏好、交接摘要 | 驗證角色範圍、缺少 agy、審查退回與中途換 PM。無法安全接手時保留原工作，提供原 PM 入口及唯讀摘要 |

P0 的環境、證據和限制見 [實機紀錄](orca-p0.md)。若新對話無法接管，先交付查詢與回到原協調者的流程。聊天捷徑另行驗證。

### P0 之後的實作決定

- PM 選項保留 `codex`、`agy`。啟動前對照 `agent installed`，將 agy 映射為 `antigravity`。本機 Orca 預設為 Claude，不能省略 agent 參數。
- 區分「回到同一 Run」和「追加工作」。resume 只執行綁定及查證，不發 send。對已完成的 Dispatch 發送新工作會產生新的 Task 和 Dispatch。
- 交接時保存 Run ID、必要的 Task／Dispatch ID、待答問題 ID 和最後觀察到的 consumer_generation。交接前後比對世代與 run-current，若結果衝突便停止寫入，不能單憑世代推定新 PM 身分。Chat 的 coordinator_handle 為空時也可能正在帶隊。
- 狀態頁要區分「訊息已送達」和「已有答覆」。新對話若只查未讀，可能漏掉已被舊 PM 收到的提問。

## 第一個開發里程碑：重開後能安全查進度

先交付唯讀查詢，與階段 0 的派工實驗分開驗收。使用者在 Orca 聊天輸入「用 swarm 查進度」時，Skill 只執行 `swarm orca status --json`。未安裝 Skill 時也能直接從終端機使用 CLI。不可依賴某個 hook 成功執行才記得上次工作。

### 已核對的資料邊界

本機 Orca 1.4.311 實測，未綁定時 `run-current` 回傳 `{"ok":true,"result":{"runId":null}}`。這只代表呼叫者沒有目前的 Run。實測 `run-list --full` 的項目有 id、objective、coordinator_handle、consumer_generation、legacy、created_at、updated_at，缺少工作區路徑。清單可能分頁，無法用時間、標題或只有一筆來證明歸屬。不能把 coordinator_handle 當專案 ID。

沿用 `project_root(cwd)` 取得 Git 工作樹根目錄，再解析實體路徑。同一 repo 的兩個 worktree 各自保存索引。非 Git 資料夾要有已確認的根目錄，避免從任意子目錄推測。已知工作區 ID 不一致時停止選取。索引只在後續建立 Run 取得回執、或使用者明確關聯既有 Run 時寫入。初版沒有索引時，允許 `status --run ID` 明確檢視單筆，不會產生永久關聯。

### CLI 契約（提案）

| 入口 | 可做的事 | 不做的事 |
| --- | --- | --- |
| `swarm orca doctor [--json]` | 確認選用的 Orca 執行檔、版本、本機連線、呼叫者身分是否可解析、codex 和 agy 是否在 PATH | 不啟動應用程式、不安裝、不把 CLI 存在視為能當 PM |
| `swarm orca status [--run ID] [--json]` | 指定 ID 優先，否則查目前專案索引。用 run-show 核對，再取得 task-list、worker-list、gate-list，各帶同一 Run ID | 不切換綁定、不建立索引、不讀取未指定收件匣、不喚醒 worker |

JSON 是 Conclave 對外格式，與 Orca 原始回應分開維護。標準輸出只有一份 JSON，診斷寫到標準錯誤。下例表示沒有可確認的本專案紀錄。

```json
{
  "schemaVersion": 1,
  "backend": "orca",
  "state": "unlinked",
  "binding": "none",
  "runId": null,
  "tasks": null,
  "workers": null,
  "gates": null,
  "next": "specify_run"
}
```

| state | 結束碼 | 「繼續」如何回應 |
| --- | --- | --- |
| ready | 0 | 顯示工作摘要。只有確認已綁定該 Run 的協調者才可接著處理，第一階段止於摘要 |
| unlinked | 0 | 說明沒有專案關聯，可指定 Run ID 查詢。不可聲稱沒有任務 |
| ambiguous | 2 | 列出本工作區已確認的候選，等待選擇 |
| stale | 2 | Orca 明確回報找不到索引所指的 Run，保留索引供查證 |
| partial | 3 | 部分資料缺失、權限不足或分頁未完整，標出未知欄位 |
| unavailable | 4 | 無法連線、缺少 CLI 或主要回應無法解析，提供排查方式 |

binding 獨立表示 same、other、none、unknown。一般 shell 缺少身分時是 unknown，仍可從已確認的索引查詢。ready 只代表查詢完整。各集合用 null 表示未知，完整查詢後確定沒有項目才用空陣列。若 Orca 未提供驗收證據，畫面顯示「待 PM 核對」。

### 開發拆分與測試

1. **CLI 與隔離**。新增 orca 子解析器，保留裸指令預設值。以假執行檔記錄 argv，驗證 doctor 和 status 只呼叫允許的查詢，且不經過 Core、Herdr、Claude 或既有 PM 啟動流程。
2. **歸屬與摘要**。用暫存 CONFIG 和兩個 worktree 測同名目標、路徑別名、索引損毀、跨專案與多筆候選。未指定 ID 且無可信關聯時，不顯示全機清單。比較查詢前後索引內容與修改時間。
3. **失敗案例**。模擬 gate-list 被拒、worker-list 有下一頁、Orca 逾時、回傳格式變動。不得把未知轉為零人、已完成或無待決事項。保留既有 PM 與 skills 測試作回歸檢查。
4. **實機驗收**。隔離專案中，逐一記錄原對話、新對話、一般 shell 的 binding 與狀態，查詢前後比對 Run 綁定、未讀數和 Dispatch ID。先驗證不改狀態，再另外測 run-use。若無法證明接手後誰收到回報，維持唯讀。

第二個里程碑才開放建立和派工。每次建立或派工先在工作區鎖內記錄操作 ID 與待確認狀態，再送出，取得回執後更新索引。另一個對話遇到待確認操作時只查證，不再送出。若在送出與寫入回執之間中斷，且沒有可靠的請求 ID 或唯一對應證據，顯示「結果未確認」，保留人工核對入口。

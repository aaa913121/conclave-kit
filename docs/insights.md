# Conclave Insights 與交接

在同一專案根目錄執行。Herdr 看板可直接追蹤，Orca 使用既有的調度命令。兩者都不會因為收集資料而呼叫模型。

## Herdr

```sh
swarm task "修正匯出欄位" --role code --size normal
# 實際派工、測試與複核後，按實情填寫任務編號及代理
swarm task --done 1 --actual claude --qa pass --review codex
swarm insights
```

- 建單時記錄建議和額度，派工貼文記錄每次收件代理與投遞狀態，結案記錄時間。收件次數包含補充訊息，送達不代表執行成功。沒有提供職能時仍記流程，職能列為 unknown。已存在的舊任務不回填。
- 不確定主責時用原本的 `swarm task --done 1`。這和 PM 的全隊 [done] 一樣只關閉任務，沒有驗收成績。請先逐筆結案再貼全隊完成，首次結案為準。收件者不推定為主責。不要在同一工作另外執行 route begin。
- 驗收填 pass、partial、failed 或 untested。返工加 `--rework`，複核填實際代理、self 或 none。可選 `--tokens 1250 --usd 0.02 --rating 4`，只填有證據的實際用量、美元成本或使用者明確給的 1–5 分。未知留空。
- `CONCLAVE_INSIGHTS=0` 可停用看板自動記錄，請在啟動 PM 前設定並沿用。原有看板和明確執行的 route 命令仍正常運作。

## Orca

依[調度流程](agent-route.md)使用 `swarm route begin tests large --backend orca`、`fail` 和 `done`。done 也接受用量、成本與評分。未接管 Orca 的 Run，未回報的原生派工不會自動出現。recommend 只預覽。全域 agent-route 的資料另存。

## 如何讀報告

```sh
swarm insights --days 14
swarm insights --json > insights-export.json
```

以建單時間選取近 30 天。首選採用率只比較有建議且有主責回報的首輪。換人表示同一調度有多次嘗試。一次通過只計第一次就通過且沒返工的比例，分母是已回報結果的首輪。各次通過率、返工率及含等待的耗時排除 untested，仍包含額度和系統失敗，請搭配失敗原因解讀。回報為自報，無法證明因果或節省金額。

JSON 的 agents 依後端、職能、規模、代理和模型分組，包含用量及金額合計、平均評分與各自樣本數。decisions 按首選採用、改派或無建議、最終來源、複核方式彙整結案結果。extra 包含本機模型或免費候選。近 30 天同組不足 5 筆時維持預設排序。額度與權限規則仍優先。報告提示不自動修改策略。

預設保存在 `~/.config/conclave-kit/route/<目錄雜湊>`。沿用 route 紀錄，沒有額外上傳。看板觀測不複製標題或訊息，原始 route 紀錄可能含專案名稱、模型、額度與派工 ID。JSON 匯出只含彙總，代理和模型名稱仍可能可識別。預設不自動刪除。確認備份後才使用 `swarm insights --days 30 --clear-closed --yes`，永久清除本目錄該期間開始的已結案紀錄，包含 route 原始明細，會影響後續排序。保留進行中項目、代理池、冷卻、看板及交接。

## 續作

從互動終端回到同一家的原生對話。先確認 ID 和工作目錄，去掉 --dry-run 才會啟動。支援 codex、claude、agy。使用該 CLI 的本機登入和原生權限流程，能否恢復及原始工作區由該 CLI 決定。這不會重設看板、註冊 PM 或停止舊程序，避免同時操作同一對話。

```sh
swarm resume SESSION_ID --agent codex --dry-run
```

換成另一家或已在對話內，先由原代理保存短摘要，接手者讀取。摘要不是完整對話。可省略原生 ID 和 --agent，只用產生的交接編號。

```sh
printf '%s\n' '已修正欄位，下一步跑 CSV 回歸測試，尚未發布。' | swarm checkpoint
swarm resume --list
swarm resume --here
swarm resume HANDOFF_ID --here
```

交接獨立存放在 `~/.config/conclave-kit/handoffs/<Git 根目錄雜湊>`，非 Git 目錄以工作目錄為準。明文保存，限 2000 字，不要放秘密，確定不再需要時可自行移除對應編號的 JSON。提供 `checkpoint SESSION_ID --agent codex` 可讓 --here 用原生 ID 查找最近一份已存摘要。無摘要時不讀取代理歷史。上述設定根目錄可用 CONCLAVE_CONFIG 替換。

從本倉庫根目錄執行 `./setup install` 安裝 CLI 和 Skill。若希望在明確要求交接時優先使用 Conclave，可選擇 `./setup install --global`。使用 `swarm install --status` 確認。參見[安裝與移除](../README.md#安裝與移除)。

重新載入技能後輸入「$swarm 儲存交接」或「$swarm 繼續 交接編號」。其他代理可使用相同 CLI，技能入口取決於宿主。

## 交給另一個代理繼續

完整交接會在同一個本機專案根目錄啟動新對話，使用所選代理的訂閱。原生 Session ID、Herdr PM 和 Orca Run 綁定都不會被移轉。僅在信任工作區且原代理已停止改檔時使用。請先確認沒有在途的重複工作。

在互動終端執行 `swarm handoff agy`，輸入一行摘要，再從本機清單指定模型。已有 checkpoint 可改用下面的流程。請將 KEY 和 MODEL 換成實際值。支援 agy 與 codex。

```sh
swarm handoff agy KEY --model MODEL --dry-run
swarm handoff agy KEY --model MODEL
swarm handoff status KEY
```

- 對話中可以說「$swarm 交給 agy 繼續，模型用 MODEL」。也可用 CONCLAVE_HANDOFF_AGY_MODEL 或 CONCLAVE_HANDOFF_CODEX_MODEL 預先指定模型。未指定時不自動選模。非互動模式省略編號時從 stdin 讀取新摘要，預檢不會建立紀錄。
- 依選用的環境驗證目前工作區、本機安裝、模型、冷卻及額度。agy 只使用 Gemini Models 窗口及可指定的 Gemini 模型，排除 orchestrator。Codex 讀取近期本機用量。未知或最低剩餘不足 20% 時不啟動。這是一般任務門檻，無法保證實際計費。只有選用 Orca 才會查詢 Orca，所有環境都會查詢用量，模型清單查詢可能開啟探索工作階段。
- delivered 在 Orca 表示收到 handle 與提示送達回執，在其他環境只代表已成功建立程序或終端。接手端依提示用一次性接手碼領取本機摘要，才會變成 accepted。這只證明摘要被領取，無法驗證代理身分、後續工作或驗收。接手碼會出現在啟動提示與命令參數，勿分享。摘要未放在啟動參數內，領取後會進入接手代理的對話。
- launching 或 unknown 時先查看該工作區和 status，不要重新提交。每個交接編號只發起一次啟動，逾時也不自動重送。若沒有接手，可在確認原啟動已停止後用 `swarm resume KEY --here` 手動續作。紀錄保存在同專案 handoffs 子目錄的 transfers 下，包含工作區路徑與 handle，僅在本機保留。
- CLI 無法強制中止舊對話。原代理在送出後應停止工作，保留對話及未提交變更，勿同時編輯。

### 環境辨識與重連

未指定 `--via` 或指定 auto 時，依以下順序選擇。指定後端無法使用時會停止，不會在另一個地方啟動。

| 判斷 | 方式 | 如何回到對話 |
|---|---|---|
| Orca 終端、Session 或 CLI 環境標記 | orca | 透過 Orca 開啟原對話 |
| HC_TERMINAL_ID | herdr | 建立獨立 Herdr 終端，可用 attach，Ctrl+\ 分離 |
| 已在 tmux，或 SSH 環境可找到 tmux | tmux | 建立背景 session，可用 attach，Ctrl+B 再按 D 分離 |
| 其他環境，包括未安裝 tmux 的 SSH | terminal | 直接在目前互動終端開啟。SSH 斷線可能中止，不能用 attach 接回 |

```sh
# 在普通 SSH 連線，從已知的 KEY 交接。MODEL 必須是該環境核准的完整模型 ID
swarm handoff agy KEY --via tmux --model MODEL --dry-run
swarm handoff agy KEY --via tmux --model MODEL
# 重新登入同一台機器後，進入相同專案
swarm handoff list
swarm handoff status KEY
swarm handoff attach KEY
```

- 省略 KEY 可在終端輸入新摘要。一般終端需互動 TTY，會等代理退出才返回。由非互動代理工具呼叫時請選有背景終端的後端。預檢不會啟動互動程序。
- 本機 agy 讀取 `agy models`；例如 Orca 的 `gemini-4-neon` 在 CLI 可能需要指定 `gemini-4-neon-high` 或其他明確強度。Codex 使用 CODEX_HOME（預設 ~/.codex）的 models_cache.json 可見清單。未找到時先登入並更新模型。預檢不會自動替換模型。
- tmux 需要 3.2 以上，macOS 可用 `brew install tmux`。重新連接需使用同一使用者、設定目錄和 tmux 伺服器，已在 tmux 時 attach 會切換 client。Herdr 需要運行中的 hc 服務。attach 僅連回仍存在的終端，不建立代理，不重送工作。機器重啟、登出清掉服務或代理退出後，改用原生 resume 或已存交接。
- list 只顯示本專案的交接摘要索引和狀態，不列出摘要內容或接手碼。舊版紀錄視為 Orca。accepted 表示曾領取，不是即時在線狀態。一般終端退出時未領取會標記 unconfirmed，請先核實再處理。

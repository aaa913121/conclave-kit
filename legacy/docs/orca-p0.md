# P0 實機紀錄：Orca 的 PM 與跨對話交接

2026-12-17，macOS 本機，Orca 1.4.311、Codex CLI 0.178.0、agy 1.5.32。使用同一個 conclave-kit 工作區的獨立 Chat 與專用 Run。所有 worker 只回報測試字串，未要求改動程式。此測試涵蓋對話切換，不涵蓋整機重啟。

## 判定標準

- **獨立帶隊**：從無綁定的對話建立 Run，派工，任務完成且該 PM 收到 worker_done。
- **接手**：新對話確認未綁定，run-use 後 run-current 指向目標，能辨識原任務和成員。另查舊 PM 是否仍綁定。
- **接手後派工**：對已結案的 Dispatch 發一次新指示，檢查原 Task 不變、新 Task 與回報落在同一 Run，且由新 PM 收到。新指示是刻意追加的工作，不能當作重複派工。

## 基本帶隊與未決問題

| PM | Run | 原 Task | 原 Dispatch | 實際回報 |
| --- | --- | --- | --- | --- |
| Codex | run_0654f4c9ca1e | task_1c72b25c8d5c | ctx_bbdb46d81175 | P0-CODEX-OK |
| agy | run_ed0fac1bccd9 | task_341dbde16f35 | ctx_82633248daa3 | P0-AGY-OK |
| Codex → 新 Codex | run_07ad6b505e5b | task_cd687af1ca1f | ctx_caa99c441a2f | P0-CC-714 |

前兩組由各自的 PM 建立 Run，明確指定 Codex worker，兩個 PM 的對話都收到成功回報。

第三組在 worker 詢問「交接驗證碼？」後交接。原 PM 已收到 msg_8fedc6dbc9b9，收件匣顯示 handled=true，當下仍未回覆。新 Codex 取得指定 Run 與問題 ID，接手後回覆 P0-CC-714，並收到該碼的 worker_done。原 Task 和 Dispatch 不變，沒有重派。原 Codex 在兩個測試 Run 都轉出後，run-current 回傳 null。

## 跨模型交接

| 原 PM → 新 PM | 接手的 Run | 追加 Task | 追加 Dispatch | 新 PM 收到 |
| --- | --- | --- | --- | --- |
| Codex → agy | run_0654f4c9ca1e | task_d21bdd3fc983 | ctx_9b607558612d | P0-C2A-OK |
| agy → Codex | run_ed0fac1bccd9 | task_c95c180b4584 | ctx_811064ac5952 | P0-A2C-OK |

兩個接手對話原本都未綁定，使用指定 ID 執行 run-use，核對 run-current 後，各向已完成的原 Dispatch 追加一次唯讀指示。兩個新 PM 的對話均收到對應的 worker_done。舊 agy 在交接後另查 run-current，結果為 null。

三個 Run 的 consumer_generation 均從 1 變為 2。最終 worker-list 共五筆 succeeded，收件匣共五筆 worker_done，未使用強制接管。保留 Run 與測試對話供查核。

**結論**：本機 Chat 可以選用 Codex 或 agy 作為 PM，兩者可互相交接。此次明確提供目標 Run ID，沒有驗證自動尋回、跨工作區、舊 PM 異常終止或同時競爭接手。未決提問僅測 Codex → Codex，跨模型測的是已完成工作後追加指示。未測 agy → agy。

## 實測注意事項

1. 本機 agent installed 的 ID 是 codex、antigravity。使用者輸入 agy 時須轉為 antigravity。此機預設為 Claude，所以每次啟動都必須傳入明確的 agent。
2. Codex Chat 建立 Run 後，run-current 能讀回正確 ID，run-show --full 的 coordinator_handle 卻是 null。不能據此判定 PM 已離線。
3. task-list 精簡輸出在 dispatched 時有 dispatchId，完成後可能省略。用 worker-list 的 taskId 對照，保留歷次 Dispatch。指派是否完成與終端機是否釋放須分開呈現。
4. handled=true 不能單獨推論問題已解決。交接摘要應保存未決問題的 ID，查核是否已回覆及原 Task 是否已結案，不能僅靠未讀清單。

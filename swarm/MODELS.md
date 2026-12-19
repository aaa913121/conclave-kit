# 誰適合做什麼（PM 分工時看這張）

原則：**每個模型做它擅長的事，額度緊的留給只有它能做的事。**

| 工具 | `--agent` | `--model` | 官方說它適合 | 在這個團隊裡 |
|---|---|---|---|---|
| Claude Code | `claude` | `fable`（Fable 5.2） | 最高能力；跑好幾小時的 agent、多步驟的研究和分析 | 只給 PM：規劃、分工、判斷、驗收 |
| Claude Code | `claude` | `opus`（Opus 5.5） | 複雜的 agentic coding：長時間自主寫程式、大型重構、複雜的系統工程 | 架構師：難的、量大的程式 |
| Claude Code | `claude` | `sonnet`（Sonnet 5.5） | 日常寫程式、資料分析、內容製作，速度和能力兼顧 | 工程師、審查員 |
| Claude Code | `claude` | `haiku`（Haiku 5.5） | 最低的延遲和價格；大量、直接的工作，subagent 工作 | 量大但單純的：資料、文字、檢查腳本 |
| Codex | `codex` | 預設（GPT-6.1 Sol） | agentic coding、操作電腦、讀文件 | 審查員（只讀不改）；或需要產圖時才用，額度留給它 |
| Antigravity | `agy` | 預設（Gemini 4 Neon） | 內建瀏覽器：實際操作網頁、看 console 和 network 錯誤、截圖、量效能、錄影 | 測試員：只做實機測試，額度留給測試 |

- Claude 這邊的額度最寬，**程式一律交給 Claude 的成員**；Codex 和 Antigravity 的額度比較緊，不要叫它們寫程式或做別人也能做的事。
- Claude 要開幾個人看工作量：小案子一個 `opus` 就夠；程式分得開（例如核心和介面）再加一個 `sonnet`；有大量資料或文字再加一個 `haiku`。每多一個人就多一份溝通，不要為了湊人數而加。
- `--model` 填的是那一家自己的模型名稱；不填就用那一家的預設。

來源（2026-12-07 讀）：

- Claude：<https://platform.claude.com/docs/en/about-claude/models/choosing-a-model>
- GPT-6.1 Sol：<https://openai.com/index/introducing-gpt-6-1-sol/>（這一頁沒有提產圖；產圖是 Codex 工具的功能）
- Antigravity CLI：<https://antigravity.google/docs/features?tab=cli>

## 職位 × 模型 排序表

照這張表挑，不要隨機。**1 = 首選，2 = 首選額度不夠或要換個視角時，3 = 最後才用，— = 不要用。**
排序是依下面「事實」欄加上本專案的額度限制（見上面）做的判斷，不是官方排名。

| 職位 | Fable 5.2 | Opus 5.5 | Sonnet 5.5 | Haiku 5.5 | GPT-6.1 Sol（Codex） | Gemini 4 Neon（agy） |
|---|---|---|---|---|---|---|
| PM | **1** | 2 | 3 | — | — | — |
| architect | 3 | **1** | 2 | — | — | — |
| implementer | — | 3 | **1** | 2（單純、量大的部分） | — | — |
| reviewer | — | 3（關鍵模組） | **1** | — | 2（要不同模型的視角時） | — |
| tester | — | — | — | — | — | **1**（唯一有內建瀏覽器） |
| artist | — | — | — | — | **1**（Codex 內建產圖） | 2（圖片由另一個模型 Nano Banana 2 產，未驗證能否被 agy 成員使用） |
| composer | — | — | — | **1**（只負責呼叫 gateway、存檔） | — | — |

### 事實（2026-12-15 讀官方頁面）

| 模型 | 官方說適合 | 價格（每百萬 token 輸入／輸出） | 速度 | 脈絡 | 限制 |
|---|---|---|---|---|---|
| Fable 5.2 | 要求高的推理、長時間 agent 工作、多步驟研究 | $8 / $40 | 中等 | 1M | 最貴；頁面沒列弱點 |
| Opus 5.5 | 長時間 agentic coding、大型重構、複雜系統、電腦操作 | $4 / $20 | 中等 | 1M | 強制 tool_choice、關閉 thinking 或用 computer_20251124 工具時，換模型前要先看 breaking changes |
| Sonnet 5.5 | 速度和能力兼顧：修 bug、目標明確的程式、資料分析、agentic 工具使用 | $2 / $10 | 快 | 1M | 頁面沒列 |
| Haiku 5.5 | 大量、低延遲：分類、擷取、路由、subagent | 約 $0.10 起 / $0.50 起（頁面沒給單一價格） | 最快 | 1M | 頁面沒列 |
| GPT-6.1 Sol | 日常專業工作；電腦操作；讀有表格、圖表的 PDF | $2 / $10 | 標準速度頁面沒寫（另有 Ultrafast，宣稱快 8 倍，尚未上線） | 頁面沒寫 | 最難的科學研究任務官方建議用 GPT-6 Astra；官方自己說事實錯誤率 7.7%（刻意出難題的測試） |
| Gemini 4 Neon | 需要最大推理深度的單一模型工作；是 agy 的預設模型 | 頁面沒寫（要付費方案：AI Pro／Ultra／Enterprise） | 頁面沒寫 | 512K | 免費和 Plus 方案不能用；產圖用另一個模型 |

- 價格和脈絡長度是官方頁面寫的數字；「適合什麼」也是官方的說法；排序（上表）是我的判斷。
- 媒體模型（音樂、影片、語音）不在表內：OmniRoute README 沒寫上游模型和價格，確認後再補。
- 標「未驗證」的格子，開成員前先試一次再信。

## 免費模型使用規則（經 OmniRoute gateway）

免費額度可能隨時調整、限速或下架；能力和價格 OmniRoute 文件沒寫，所以**還沒排進上面的排序表**。實測過再補。

- **可以用**：量大又單純的工作（摘要、格式轉換、資料整理，原本給 Haiku 的那種）、簡單的第二意見審查、`composer` 的呼叫端。
- **不要用**：PM、architect、implementer 寫核心程式；任何一旦失敗代價高的工作。
- **內容限制**：私有專案的程式碼、機密、客戶資料不送免費上游。Logfare 會記錄每個請求，有些免費服務可能拿提示詞訓練。只送公開或無所謂的內容。
- **要避開**：標 `tos: avoid` 的來源（例如 Kiro）。不要改掉 OmniRoute 預設的 `excludeTosAvoid`。不要為了多拿額度建立多個帳號。
- **怎麼開始**：先連 Groq、Gemini（要 API key，不用 KYC），設一個只含免費來源的 combo，用 `auto/coding:free` 跑幾個小任務，看過實際品質再決定能放哪個職位。
- 來源：OmniRoute `docs/getting-started/FREE-TIERS-GUIDE.md`（2026-11-24 版，2026-12-15 讀）。

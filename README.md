# conclave-kit

繁體中文｜[English](README.en.md)

給 Orca 使用者的跨廠商代理工具箱：彙整 Claude、Codex、Antigravity 的剩餘額度，依額度建議派工，統計派工成效，並在不同代理之間交接工作。Orca 負責開代理、管工作區與派工；Conclave 補上 Orca 沒有的跨廠商額度與交接。

早期版本在 herdr-core 上用共用看板帶隊，那部分已進入封存過渡期，見文末「Herdr 看板（封存過渡期）」。

## 語言

CLI 與調度 hook 預設依系統語言顯示，可設定 `CONCLAVE_LANG=zh-TW` 或 `CONCLAVE_LANG=en` 指定語言。Orca 側欄預設跟隨瀏覽器語言，點選頂端的 **中文 / EN** 即可切換並記住選擇。

## 先試 CLI

建議 macOS、Python 3.9 以上。使用 Python 標準庫，調度紀錄鎖需要 POSIX。以下指令在下載的目錄執行，不用啟動 Herdr 或登入代理。

```sh
export PATH="$PWD/swarm:$PATH"   # 僅本次終端
swarm insights
swarm resume demo-123 --agent codex --dry-run
```

在其他專案使用時請回到該專案根目錄。[成效報告與對話交接](docs/insights.md)涵蓋資料保存、匯出、清除及可選的 `$swarm` 技能。

## 安裝與移除

下載後在倉庫根目錄選一種方式。需要保留這份倉庫，連結會直接使用其中的程式與技能。

| 指令 | 適合情境 |
|---|---|
| `./setup install --cli-only` | 只用終端機的 `swarm` |
| `./setup install` | 預設安裝 CLI 與 Skill。在支援的對話明確呼叫 `$swarm` |
| `./setup install --global` | 另在 Codex、Claude Code 與 Gemini 的使用者規則加入自然語言交接偏好 |
| `./setup install --hooks` | 另加每輪調度 hook，側欄的「誰在做事」與「Token 消耗」才有資料 |
| `./setup install --budget` | 選用：另加 session 用量提醒 hook（見下） |

CLI 連結位於 `~/.local/bin/swarm`。若 shell 找不到指令，將 `export PATH="$HOME/.local/bin:$PATH"` 加入 shell 設定。Skill 連結位於 `~/.agents/skills/swarm` 和 `~/.claude/skills/swarm`。安裝後開新對話，技能顯示方式依宿主而異。

```sh
swarm install --status            # 檢查連結、規則與 PATH
swarm install --global --dry-run  # 預覽進階模式
swarm install --global           # 加入全域偏好
swarm uninstall --global         # 只移除全域偏好
swarm uninstall --hooks          # 只移除調度 hook
swarm uninstall                  # 移除安裝器建立的連結、規則與 hook
```

全域模式在 `~/.codex/AGENTS.md`、`~/.claude/CLAUDE.md` 和 `~/.gemini/GEMINI.md` 加入標記區塊。遇到「交給 agy 繼續」這類明確的換手請求時，讀取規則的代理會被指示優先使用 Conclave。這是提示規則，無法保證所有宿主都優先觸發。詢問額度、討論功能或要求審查不觸發。交接支援一般終端、tmux、Herdr 與 Orca，需要已核准的模型。詳見[交接流程](docs/insights.md)。

`--budget` 是選用功能，對已存在設定資料夾的宿主（Claude Code、Codex、Gemini CLI）各在 hook 清單最後加入一筆 `swarm/session-budget`，位置與 `--hooks` 相同（Gemini CLI 只在找得到 `gemini` 指令時才加，因為 Google 已把多數帳號轉到 Antigravity CLI）；Antigravity CLI（`agy`）則在 `~/.gemini/config/hooks.json` 加入名為 `conclave-session-budget` 的一組，掛在 `PreInvocation`（agy 沒有每輪事件，所以每次呼叫模型前檢查，同一階段只提醒一次），不動其他工具的設定。它只讀本機 session 紀錄（Claude Code 與 Codex 的 `.jsonl`、Gemini CLI 的聊天紀錄，Claude Code 以各次回覆的 usage 加總，Gemini 以各則回覆的 `tokens.total` 加總），累計 token 達 3,000 萬、6,000 萬、1 億，或對話超過 3、6 小時時，各提醒一次代理收尾（更新進度檔、`swarm checkpoint`）並建議你開新 session；不會自動開代理或接手。門檻可用環境變數 `SESSION_BUDGET_MTOKENS`（預設 `30,60,100`）與 `SESSION_BUDGET_HOURS`（預設 `3,6`）調整。它不建立 CLI 連結，直接使用倉庫內的腳本，所以需要保留這份倉庫。`./setup uninstall --budget` 只移除這一筆，不動其他 hook。Codex 第一次執行新 hook 時要在 `/hooks` 核准。
`--hooks` 在已存在設定資料夾的宿主加入每輪呼叫 `agent-route hook` 的設定：Claude Code 的 `~/.claude/settings.json`（UserPromptSubmit）、Codex 的 `~/.codex/hooks.json`（UserPromptSubmit）、Gemini CLI 的 `~/.gemini/settings.json`（BeforeAgent）。新項目加在最後，既有 hook 不動；已有 agent-route hook 的宿主略過。修改前會備份原檔，解除時只移除安裝器加入的那一筆。Codex 第一次執行新 hook 時會要求你信任它。hook 只記錄調度建議，不會啟動任何代理。

所有安裝與解除指令都接受 `--dry-run`。重複安裝只補缺項。既有同目標連結不會被接管，同名衝突或規則區塊遭編輯時會停止。安裝紀錄與變更前的規則備份放在 `~/.config/conclave-kit/installer/`，請妥善保管。解除時保留備份、任務、交接與其他設定。也可以用 `./setup uninstall`。

## 從 SSH 交接與接回

在同一個專案根目錄執行。已安裝 tmux 3.2 以上時，普通 SSH 連線預設在背景建立獨立 tmux 工作階段。請依提示輸入摘要、選擇模型。斷線後可重新登入同一帳號，再用交接編號接回。

```sh
swarm handoff agy --via tmux
swarm handoff list
swarm handoff attach KEY
```

可用 `--via terminal` 在目前終端直接操作，或指定 `--via herdr`、`--via orca`。詳見[環境辨識與重連](docs/insights.md#環境辨識與重連)。

## Orca 側欄

`swarm/orca-panel/` 是 Orca 外掛，在右側欄顯示三個分頁：

- **總覽**：本專案與其他專案的代理動態、最新回覆摘要，以及交接、checkpoint 與調度的時間軸。另有「誰在做事」與「Token 消耗」：近 7 或 30 天每個代理實際收到、執行、複核了幾次，各場景是否經 Orca 核實，以及主對話與派工各用了多少 token（Claude Code、Codex、OpenCode 2、Kilo 讀本機紀錄）。運作中的 Codex 與 Claude Code 卡片會顯示目前 session 的用量與距離收尾門檻（用 `swarm/session-budget --report` 唯讀計算；依工作資料夾配對最近的紀錄，所以是估計值）。
- **調度**：四種職能的派工建議、免費與備援候選、近 30 天成效。
- **額度**：三家的剩餘額度與重置倒數。

```sh
orca plugin validate swarm/orca-panel --json   # 安裝前檢查
orca plugin install ./swarm/orca-panel          # 之後改版用 orca plugin update local.conclave-route
```

權限與資料範圍見 [調度策略](docs/agent-route.md#orca-右側欄)。

## 派工前先看額度

在專案目錄執行 `swarm route recommend tests large --backend orca` 預覽分工，`swarm/usage` 查看各家剩餘額度。兩者都不會啟動代理。詳見[調度策略、結案查核與 Orca 右側欄](docs/agent-route.md)。

## Claude 用量來源

Claude 沒有可直接查詢額度的公開介面，`swarm/usage` 和額度分頁讀的是 Claude Code 狀態列帶出的資料。執行 `swarm statusline enable` 會把狀態列改成先經過 `swarm/statusline-tap`，它記下用量後再照常顯示你原本的狀態列。`swarm statusline disable` 可還原，改之前的設定備份在 `~/.config/conclave-kit/statusline/<設定識別碼>/settings.json.before`。

## 結構

- `setup`：檢查環境（等於 `./swarm/swarm doctor`）
- `swarm/swarm`：主入口，常用 `usage`、`route`、`insights`、`handoff`、`checkpoint`、`resume`、`install`；其餘看板指令屬於過渡期
- `swarm/agent_route.py`：`swarm route` 的專案層級調度
- `swarm/agent-route`：全域調度 hook，由 `swarm install` 連到 `~/.local/bin/agent-route`
- `swarm/insights.py`、`swarm/handoff.py`、`swarm/continuation.py`：成效統計與交接
- `swarm/usage`：三家額度彙整
- `swarm/orca-panel/`：Orca 側欄外掛
- `swarm/statusline-tap`：Claude 狀態列轉接，額度分頁依賴它
- `swarm/RULES.md`、`swarm/roles/`、`swarm/MODELS.md`：成員規則、角色說明、模型適用範圍
- `skills/swarm/`：`$swarm` 交接技能
- `legacy/`：已封存的 Herdr 看板面板、網頁版看板、團隊範本與舊規劃文件

## Herdr 看板（封存過渡期）

Orca 已涵蓋開代理、派工與監看，Herdr 看板不再新增功能。`swarm` 的看板指令與 Herdr 側欄仍可使用，預計在[封存規劃](docs/archival-plan.md)第三階段移除；封存前的完整版本在 git tag `archive/herdr-swarm-v1`。

### 快速開始

不綁定任何一家：**有哪家的 agent CLI 就用哪家**，只裝一家也能跑。

1. **裝 herdr-core（`hc`）和 herdr**：照 herdr 官方說明自己選方式安裝。
2. **裝並登入你有的 agent CLI**，至少一個：`claude`（Claude Code）、`codex`（Codex）、`agy`（Antigravity）。
3. 下載並檢查環境：

```sh
git clone https://github.com/aaa913121/conclave-kit.git
cd conclave-kit
export PATH="$PWD/swarm:$PATH"
./setup          # 告訴你缺什麼；什麼都不會幫你裝
```

4. 在 herdr 開一個 pane，進到要做事的專案資料夾，執行 `swarm`。
   - 專案還沒接上，它會問你要不要在 `CLAUDE.md` 加一段說明（按 Enter 就是同意）。
   - 第一次會問誰當 PM（只列出你有裝的 agent）；選過之後**這個專案固定用它，不再詢問**。想換：面板的 PM 卡片，或 `swarm --change`、`swarm pm codex`；直接執行 `swarm pm codex` 可能結束既有 PM 對話。Herdr 中可用 `swarm pm codex --open` 開新分頁保留舊對話。
   - 在 herdr 裡會在旁邊自動開出看板面板（同一個分頁只開一次；不想要就加 `--no-panel`）。
   - 然後這個終端機就變成 PM。
5. 用白話告訴 PM 你要做什麼，例如：「我要在訂單列表加 CSV 匯出，用 laravel 團隊」。PM 會替你開好整隊。

PM 實際執行的指令：

```sh
./swarm/swarm init --title "新增訂單匯出"
./swarm/swarm up laravel --goal "訂單列表加 CSV 匯出"
```

團隊範本在 `legacy/teams/*.json`（`web`、`backend`、`laravel`），每個成員的 `brief` 裡 `{goal}` 會換成 `--goal`。範本裡指定的 CLI 你沒裝時，`up` 會改用你有的那一家（模型名稱不沿用，用該家預設）；`optional` 成員（`artist`、`composer`）沒有對應的 CLI 就略過。

### 看 PM 的 context 用量、一鍵壓縮

在面板「總覽」會有「PM 的 context 用量」卡片（PM 是 Claude 時）。第一次按「啟用」（要確認兩次）：`swarm statusline enable` 會把 Claude Code 的狀態列改成經過 `swarm/statusline-tap`，它先記下用量，再照常顯示你原本的狀態列，所以不會弄壞你的設定。啟用後會顯示百分比，PM 閒置時可按「壓縮對話」（送 `/compact`）。`swarm statusline disable`（或面板的「停用用量顯示」）可還原；改之前的設定備份在 `~/.config/conclave-kit/statusline/<設定識別碼>/settings.json.before`。

### 用在別的專案

不用先設定：進到那個專案資料夾執行 `swarm` 就好（見上面第 4 步）。它會自動接上，並用你選的 agent 開 PM。

接上做的事，也可以自己單獨做：

```sh
swarm adopt ~/path/to/你的專案 --dry-run   # 先看會改什麼
swarm adopt ~/path/to/你的專案
```

它會把 `swarm` 連到 `~/.local/bin`（要在 PATH 裡），並在那個專案的 `CLAUDE.md`（有 `AGENTS.md` 也一併）加一段標記區塊，說明誰是 PM、規則檔在哪。可重複執行，只會更新區塊。

- 區塊裡寫的是這台機器上的絕對路徑；如果那個專案的 `CLAUDE.md` 會被別人 clone，路徑要各自重跑一次。
- 沒有終端機可以問時（例如腳本裡）不會自己改你的檔案，要加 `--yes`。
- 看板目前是全域一塊（`swarm-board`），一次只帶一個專案；同時帶兩個要設不同的 `SWARM_BOARD`，但側欄面板只看得到預設那塊。

只想先看畫面、還沒裝任何東西：`python3 legacy/server/server.py`（沒有 `hc` 時自動進模擬模式）。

### 看板協定

貼文開頭的 `@名字` 會叫醒那個人；`[done]` 回報完成、`[blocked]` 回報卡住。

### 網頁版看板

`python3 legacy/server/server.py`（沒有 `hc` 時自動進模擬模式）。只限可信任的本機使用。啟動時會印出含 token 的網址，請勿分享或截圖。詳見[安全說明](SECURITY.md)。

## 致謝與授權

早期的看板概念與部分程式（`swarm/swarm` 的看板指令、`legacy/herdr-mod`）修改自 [MomoChenisMe/herdr-swarm-kit](https://github.com/MomoChenisMe/herdr-swarm-kit)，以 MIT 授權釋出，原版權聲明保留在 [LICENSE](LICENSE)。

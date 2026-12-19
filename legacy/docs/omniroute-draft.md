# OmniRoute 接入草稿（未實作、未驗證）

> 來源：<https://github.com/cheaper-inference/OmniRoute> README（2026-12-15 讀）。
> 以下指令和環境變數沒有實際跑過，動手前先對照該專案的 docs。

## 1. 先決定哪些成員要走 gateway

| 成員 | 現況 | 建議 | 原因 |
|---|---|---|---|
| PM（claude / fable） | 官方訂閱直連 | **不接** | 最關鍵的判斷，不要多一層、不要被降級到別的模型 |
| architect（claude / opus） | 官方訂閱直連 | **不接** | 難的程式，要穩定的 Opus |
| implementer（claude / sonnet） | 官方訂閱直連 | 可選：試接 | 一般功能，量大，額度最容易用完 |
| reviewer（claude / sonnet 或 codex） | 直連 | 可選：試接 | 只讀不改，換模型風險低 |
| tester（agy） | 直連 | **先不接** | 要用 Antigravity 內建瀏覽器；README 沒說支援，未驗證 |

先只動一個成員（建議 reviewer），跑一輪看 `Dashboard → Usage` 對不對得上。

## 2. 安裝（本機、只綁 localhost）

```bash
docker run -d --name omniroute --restart unless-stopped \
  -p 127.0.0.1:20128:20128 \
  -v omniroute-data:/app/data \
  cheaperinference/omniroute:latest
```

1. 開 <http://localhost:20128>，設密碼。
2. Providers：先只接一個免費 provider 或一把便宜的 API key。**不要放主力訂閱帳號。**
3. API Keys：建一把 OmniRoute key，設滾動五小時花費上限。
4. 確認 `STORAGE_ENCRYPTION_KEY` 有產生（Docker image 第一次執行會自動產生；沒有就是明文存 key）。

## 3. 每個 CLI 怎麼指過去

統一的 endpoint：`http://localhost:20128/v1`，key 用上一步建的 OmniRoute key。

```bash
# Claude Code（Anthropic 相容；環境變數是 Claude Code 本身的設定）
ANTHROPIC_BASE_URL=http://localhost:20128 \
ANTHROPIC_AUTH_TOKEN=<omniroute key> \
claude --model auto

# Codex / 其他：README 提供的輔助指令
omniroute configure codex
omniroute run claude --model auto
```

`model` 可用 `auto`、`auto/coding:fast`、`auto/coding:free`、`auto/reasoning:pro`。
想要「只用訂閱額度、沒有就失敗，不要偷偷改走計費 API」用 `auto/subscription`（沒額度回 503）。

## 4. 接進 `swarm/swarm` 的最小改法（需要時再做）

`swarm/swarm:202` 的 `AGENTS` 是每個 CLI 的啟動命令。最小做法是加一個選用的
`--gateway` 旗標，只對有指定的成員在命令前面加環境變數，其他成員不變：

```python
# 概念示意，不是現成 patch
GATEWAY = os.environ.get("SWARM_GATEWAY_URL")   # 沒設就完全不影響現有行為
def with_gateway(agent, argv, key):
    if not GATEWAY or agent != "claude":
        return argv
    return ["env", f"ANTHROPIC_BASE_URL={GATEWAY}", f"ANTHROPIC_AUTH_TOKEN={key}", *argv]
```

`teams/*.json` 的成員可加 `"gateway": true`，沒寫就維持直連。

## 5. 風險與待驗證

- **條款**：用訂閱帳號當上游代理轉發，各家條款不一定允許；README 也說 provider 的條款由使用者自己負責。
- **agy 不確定**：未確認 Antigravity CLI 能否改 base URL。
- **行為差異**：`auto` 會在模型間切換，同一個成員前後可能不是同一個模型，審查品質會浮動。
- **專案很新**：1300+ 個 open issue，更新頻繁，升級前看 release notes。
- **多一個要維護的服務**：gateway 掛了，接它的成員全部停擺；需要時要能一鍵改回直連。

## 6. 美術與音樂音效成員（新增角色）

- 新增 `swarm/roles/artist.md`、`swarm/roles/composer.md`，PM 的職位表已加上這兩列。
- **美術**：OmniRoute 有 `/v1/images/generations`，但 `MODELS.md` 已規定 Codex 負責產圖，額度留給它。建議 `artist` 先用 `--agent codex`；Codex 額度緊時，才改用 `--agent claude --model haiku` 走 gateway。
- **音樂音效**：這是 gateway 的主要用途，原生 CLI 都沒有。用 `haiku` 當執行者，只負責呼叫 endpoint、存檔、記錄。
- 這兩個角色只在 gateway 接好、你在 Endpoints 頁確認過對應的 endpoint 和可用模型之後才開。
- 媒體 combo 可以在 OmniRoute 設成獨立的目標與策略（README 提到 images、video、music、audio 各自可設），避免音樂請求被路由到聊天模型。
- 待驗證：音樂和影片實際用哪些上游模型、有沒有免費額度、單次成本，README 沒給數字。

# legacy

Conclave 改以 Orca 為主後，與 Orca 重疊的功能移到這裡封存。封存前的完整版本在 git tag `archive/herdr-swarm-v1`。

| 路徑 | 原位置 | 說明 |
|---|---|---|
| `herdr-mod/` | `swarm/herdr-mod/` | Herdr 側欄看板面板。`swarm` 的 Herdr 指令過渡期仍從這裡同步面板 |
| `server/`、`web/` | `server/`、`web/` | 網頁版看板與資源盤點（`python3 legacy/server/server.py`） |
| `teams/` | `teams/` | `swarm up` 的團隊範本 |
| `docs/` | `docs/` | OmniRoute 草稿、Orca 整合規劃與 P0 實機紀錄、Herdr 看板截圖 |

`swarm/swarm` 內的 Herdr 看板指令會在封存規劃第三階段移除。確認 Orca 流程穩定後，整個 `legacy/` 可以刪除，需要時從 tag 取回。

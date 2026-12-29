# dsh-model-hover-card · 模型悬停能力卡

[![dsh](https://img.shields.io/badge/dsh-0.3.x-6c5ce7)](https://github.com/luo-jacky/dsh-model-hover-card)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)

Show every model's **real** reasoning-effort tiers and context-window capacity in the DSH model-selector hover card — and switch them with one click.

在 DeepSeek Harness（DSH）模型选择器的悬停卡片里，为列表中的**每个模型**显示它真实支持的「思考强度」与「上下文窗口」，点击即可切换。

## Features · 功能

- **思考强度（reasoning effort）**：档位直接读该模型目录里的 `model.reasoning.efforts`，按模型实际支持的参数动态生成，不硬编码模型→档位映射；点击档位走原生 `selectModel`，在**当前会话**立即生效，和原生模型菜单里的思考强度保持同步。未声明思考能力的模型显示「不支持」。
- **上下文窗口（context window）**：显示该模型的上下文上限与可选档位。点击档位写入该模型的适配器配置（`models[].contextWindow`），**真正生效**——它决定 DSH 压缩 / 截断该模型上下文的阈值。
- 内置常见模型容量参考表（DSH 目录未向客户端公布逐模型的 `contextWindow`），无需手工维护映射。
- 鼠标移入卡片内部不会消失，方便点选；不修改原生模型列表顺序、倍率、活动标签等核心 UI。
- 界面文案内置中英双语，跟随 DSH 界面语言自动切换。

## ⚠️ 上下文窗口是全局设置

这是 DSH 的架构决定：上下文窗口不是「按会话 / 按请求」的参数，而是模型在适配器配置里的容量值。所以点击上下文档位会：

- 修改用户配置层（`cordis.patch.yml` 里对应模型的 `models[].contextWindow`）；
- **影响该模型在所有会话中的行为**，不只是当前会话；
- 触发 Host 刷新，模型目录与压缩策略随之更新。

这是 DSH 里唯一能让上下文窗口真正生效的路径。思考强度则是会话级的，只影响当前会话。

## Install · 安装

在 DSH 的**插件（Plugins）**页添加插件，填：

```
github:luo-jacky/dsh-model-hover-card
```

装完后在输入框的模型选择器上把鼠标移到任意模型名，即可弹出能力卡。

等价的手动做法（脚本化部署）：在 profile 的 `package.json` 依赖里加
`"dsh-model-hover-card": "github:luo-jacky/dsh-model-hover-card"`，然后重启 DSH。

## Limits · 限制

- 思考强度的可选值完全取决于服务端 / 适配器为该模型声明的能力，插件不猜、不硬编码。
- 上下文档位使用内置参考值；写入的是适配器配置，因此对该模型**全局**生效。
- 写入要求设置文档可写（settings writable）；只读部署下点击会提示失败。
- 需要 DSH 0.3.x（`engines.dsh` 已声明 `>=0.3.0-rc.3 <0.4.0-0`）。

DSH 插件详情页里展示的同份说明见 [docs/DETAIL.md](docs/DETAIL.md)。

## License · 许可

[MIT](LICENSE)

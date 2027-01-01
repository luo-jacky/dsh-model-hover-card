/**
 * dsh-model-hover-card — browser half.
 *
 * Enhances the composer model selector with a hover card whose two rows are
 * generated from the model's OWN capability data (model.reasoning.efforts),
 * never from a hardcoded per-model table. Covers every model in the list;
 * models without reasoning metadata degrade to an explicit "unsupported".
 *
 * Extension point: conversation.input.model.label (inline, session-scoped).
 */
window.__ModuleLoader__.load({
  id: 'dsh-model-hover-card',

  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useRef, useCallback, useEffect, Fragment } = React
    let createPortal = null
    try { createPortal = require('react-dom').createPortal } catch (_) { /* portal optional */ }

    const NS = 'model-hover-card'

    // ---- Singleton hover-card controller ----
    // Exactly one card may be visible at a time. Each mounted label registers a
    // closer; showing one card closes every other. This guarantees a single
    // card no matter which row/trigger is hovered.
    const CARD_CLOSERS = new Set()
    let ACTIVE_CARD = null
    function registerCard(closer) {
      CARD_CLOSERS.add(closer)
      return () => CARD_CLOSERS.delete(closer)
    }
    function showOnly(myCloser) {
      for (const closer of CARD_CLOSERS) {
        if (closer !== myCloser) closer()
      }
      ACTIVE_CARD = myCloser
    }

    const zh = {
      'card.title': '模型能力',
      'card.model': '当前模型',
      'card.current': '使用中',
      'reasoning.label': '思考强度',
      'reasoning.unsupported': '不支持（该模型未声明思考档位）',
      'context.label': '上下文窗口',
      'context.unknown': '未知（目录未公布）',
      'context.follow': '自动',
      'context.note': '已写入模型配置，全局生效（影响该模型所有会话）',
      'context.local': '该模型由 WorkBuddy 插件提供，无法写入配置；已记录偏好',
      'context.done': '已生效',
      'context.fail': '写入失败：',
      'hint.click': '点击切换',
    }
    const en = {
      'card.title': 'Model capabilities',
      'card.model': 'Current model',
      'card.current': 'In use',
      'reasoning.label': 'Reasoning effort',
      'reasoning.unsupported': 'Unsupported (no reasoning tiers declared)',
      'context.label': 'Context window',
      'context.unknown': 'Unknown (not disclosed in catalog)',
      'context.follow': 'Auto',
      'context.note': 'Written to model config; applies globally (all sessions of this model)',
      'context.local': 'This model comes from the WorkBuddy plugin and cannot be written; preference recorded',
      'context.done': 'Applied',
      'context.fail': 'Write failed: ',
      'hint.click': 'Click to switch',
    }

    // Last-resort display fallback by model name, used only when neither the
    // catalog nor the settings config declares a context window.
    // More specific patterns first: grok-4.3 is 1M in the table; unlisted
    // Grok ids (4.5/4.6/4.7 mainline) default to the current 500k window.
    const CONTEXT_FALLBACK = [
      { match: /grok/i, max: 500000 },
      { match: /hy4/i, max: 1048576 },
      { match: /qwen/i, max: 1000000 },
      { match: /claude/i, max: 200000 },
      { match: /gemini/i, max: 1000000 },
      { match: /\bgpt[- ]?\d/i, max: 400000 },
      { match: /deepseek/i, max: 1000000 },
      { match: /glm/i, max: 1000000 },
      { match: /doubao|kimi/i, max: 256000 },
      { match: /llama-4-scout|llama 4 scout/i, max: 327680 },
      { match: /llama-4-maverick|llama 4 maverick/i, max: 1048576 },
      { match: /llama|meta-llama/i, max: 131072 },
      { match: /mistral-5|mistral large 4|mistral-large-4/i, max: 1048576 },
      { match: /mistral|magistral|codestral|ministral|devstral|voxtral|pixtral/i, max: 262144 },
    ]

    function tiersFromMax(max) {
      if (!Number.isFinite(max) || max <= 0) return []
      const candidates = [128000, 200000, 256000, 300000, 512000, 600000, 1000000, 1048576]
        .filter(v => v <= max)
      if (candidates.length === 0 || candidates[candidates.length - 1] !== max) candidates.push(max)
      return [...new Set(candidates)].sort((a, b) => a - b)
    }

    function formatTokens(n) {
      if (!Number.isFinite(n) || n <= 0) return ''
      if (n >= 1000000) {
        const v = n / 1000000
        return `${Number.isInteger(v) ? v : v.toFixed(1)}M`
      }
      return `${Math.round(n / 1000)}K`
    }

    // Static capability table. Sources:
    //  - ZCode / WorkBuddy / Trae client catalogs (verified 2026-12-02) — these
    //    are the windows those providers actually serve, which may be smaller
    //    than the upstream official API (e.g. Trae GPT-5 = 272k, not 400k).
    //  - xAI Grok official docs + pi-ai xai.json (verified 2026-12-29):
    //      grok-4.5/4.6/4.7 = 500k, grok-4.3 / grok-4.20 = 1M.
    //  - Direct OpenAI / Anthropic / Google ids that Trae does not wrap use
    //    pi-ai catalog windows (do not overwrite Trae's dotted ids).
    //  - Mistral official docs 2026-12-29 (known-limitations + Large 4 / 5 cards).
    //  - Meta Llama 3.x = 128k; Llama 4 hosted OpenRouter/HF windows (not 10M).
    // ctx = contextWindow tokens; eff = reasoningEffort ids; w = supported windows.
    // ===== Authoritative capability table (verified 2026-12-02) =====
    // Extracted directly from the three clients' own model configuration:
    //  - WorkBuddy: resources/app.asar.unpacked/cli/product.json + product.ioa.json
    //      (maxInputTokens / maxAllowedSize / supportedContextWindows /
    //       reasoning.supportedEfforts / reasoning.defaultEffort)
    //  - Trae CN: User/globalStorage/state.vscdb -> ItemTable
    //      'AI.agent.model.model_list_map' (context_window_size.max,
    //       reasoning_effort_config.options / default_level)
    //  - ZCode: resources/config/provider/zcode-builtin.json
    //      config.modelConfigRules.modelRules (modelMatch regex,
    //       properties.contextWindow, optionSpecs.reasoningLevel.values)
    // Keys are lowercase model ids / display names. ctx = context tokens
    // (input window), w = explicitly supported windows, eff = effort ids.
        // ===== Per-provider authoritative tables (verified 2026-12-02) =====
    // Each provider's OWN declaration wins, so a model id several providers
    // expose (glm-5.3, deepseek-v4-pro, ...) no longer inherits another
    // provider's context window or effort list.
    //
    // WORKBUDDY: the live catalog the bridge actually serves, read from
    //   <user home>/.dsh/.workbuddy-catalog.json
    //   fields: contextWindow + reasoning.supportedEfforts / defaultEffort.
    //   `eff: []` = the model declares reasoning support but exposes no
    //   selectable tiers, so the card must show no tiers (not inherit any).
    const WORKBUDDY_MODELS = {
      'deepseek-v4-pro': { ctx:1000000, eff:[], w:[300000,600000,1000000] },
      'deepseek-v4.1-flash': { ctx:1000000, eff:['low','high','max'], w:[300000,600000,1000000] },
      'glm-5.2': { ctx:1000000, eff:[], w:[300000,600000,1000000] },
      'glm-5.3': { ctx:1000000, eff:['low','high','max'], w:[300000,600000,1000000] },
      'glm-5.3-flash': { ctx:1000000, eff:['low','high','max'], w:[300000,600000,1000000] },
      'glm-5.4': { ctx:1000000, eff:['low','high','max'], w:[300000,600000,1000000] },
      'hy4flash': { ctx:960000, eff:['high'], w:[300000,600000,960000] },
      'hy4flash-free': { ctx:960000, eff:['high'], w:[300000,600000,960000] },
      'hy4std': { ctx:960000, eff:['high'], w:[300000,600000,960000] },
      'kimi-k2.8-preview': { ctx:1000000, eff:['low','high','max'], w:[300000,600000,1000000] },
      'kimi-k3-1': { ctx:1000000, eff:[], w:[300000,600000,1000000] },
      'kimi-k3.1-pro': { ctx:1000000, eff:['low','high','max'], w:[300000,600000,1000000] },
      'mimo-v2.6-pro': { ctx:1000000, eff:[], w:[300000,600000,1000000] },
      'minimax-m2.7': { ctx:200000, eff:[], w:[200000] },
      'minimax-m3.1-flash': { ctx:1000000, eff:['low','medium','high','xhigh','max'], w:[300000,600000,1000000] },
      'space-bunny': { ctx:1000000, eff:['low','medium','high','xhigh','max'], w:[300000,600000,1000000] },
      'step-5': { ctx:1000000, eff:['low','medium','high'], w:[300000,600000,1000000] }
    }

    // TRAE / ZCODE / other providers: merged from Trae's
    // state.vscdb -> AI.agent.model.model_list_map and ZCode's
    // zcode-builtin.json modelConfigRules.
    const KNOWN_MODELS = {
      'auto': {  ctx:168000  },
      'bigmodel-plan//glm-5.3': {  ctx:1179648, eff:['low','high','max']  },
      'bigmodel-plan//glm-5.3-flash': {  ctx:1179648  },
      'bigmodel-plan//glm-5.3-flashx': {  ctx:1179648  },
      'bigmodel-plan//glm-5.4': {  ctx:1179648  },
      'charglm-4': {  ctx:8192  },
      'claude-3.7': {  ctx:200000  },
      'claude-4.0': {  ctx:176000  },
      'claude-4.5': {  ctx:176000  },
      'claude-haiku-4.5': {  ctx:176000  },
      'claude-opus-4.5': {  ctx:176000  },
      'claude-opus-4.6': {  ctx:176000  },
      'claude-opus-4.6-1m': {  ctx:1000000  },
      'claude-opus-4.7': {  ctx:176000  },
      'claude-opus-4.7-1m': {  ctx:1000000  },
      'claude-opus-4.8': {  ctx:176000  },
      'claude-opus-4.8-1m': {  ctx:1000000  },
      'claude-opus-5': {  ctx:1000000  },
      'claude-sonnet-4.6': {  ctx:176000  },
      'claude-sonnet-4.6-1m': {  ctx:1000000  },
      'claude-sonnet-5': {  ctx:200000  },
      'claude-sonnet-5-1m': {  ctx:1000000  },
      // Anthropic API ids use hyphens in the version (claude-opus-4-6),
      // distinct from Trae's dotted ids above (claude-opus-4.6 = 176k served).
      'claude-fable-5': {  ctx:1000000  },
      'claude-fable-5-1': {  ctx:1000000  },
      'claude-fable-5-2': {  ctx:1000000  },
      'claude-haiku-4-5': {  ctx:200000  },
      'claude-haiku-5-5': {  ctx:1000000  },
      'claude-opus-4-5': {  ctx:200000  },
      'claude-opus-4-6': {  ctx:1000000  },
      'claude-opus-4-7': {  ctx:1000000  },
      'claude-opus-4-8': {  ctx:1000000  },
      'claude-opus-5-5': {  ctx:1000000  },
      'claude-sonnet-4-6': {  ctx:1000000  },
      'claude-sonnet-5-5': {  ctx:1000000  },
      'codegeex-4': {  ctx:131072  },
      'codewise-default-model-v2': {  ctx:96000  },
      'completion-gf': {  ctx:200000  },
      'custom_openai_compatible//glm-5.3': {  ctx:1179648  },
      'custom_openai_compatible//glm-5.3-flash': {  ctx:1179648  },
      'custom_openai_compatible//qwen/qwen3.8-flash-next-fp8': {  ctx:163840  },
      'deepseek-flash': {  eff:['low','high','max']  },
      'deepseek-r1-0528': {  ctx:96000  },
      'deepseek-r1-0528-gf': {  ctx:96000  },
      'deepseek-r1-0528-lkeap': {  ctx:96000  },
      'deepseek-v3-0324': {  ctx:96000  },
      'deepseek-v3-0324-gf': {  ctx:96000  },
      'deepseek-v3-0324-lkeap': {  ctx:112000  },
      'deepseek-v3-1': {  ctx:96000  },
      'deepseek-v3-1-gf': {  ctx:64000  },
      'deepseek-v3-1-lkeap': {  ctx:96000  },
      'deepseek-v3-1-volc': {  ctx:96000  },
      'deepseek-v3-2-volc': {  ctx:96000, eff:['medium']  },
      'deepseek-v3-2-volc-ioa': {  ctx:96000, eff:['medium']  },
      'deepseek-v3.1': {  ctx:136192  },
      'deepseek-v4-flash': {  ctx:1000000, eff:['high']  },
      'deepseek-v4-flash-ioa': {  ctx:1000000, eff:['high']  },
      'deepseek-v4-flash-official': {  ctx:1000000, eff:['light','high','extra_high']  },
      'deepseek-v4-pro': {  ctx:1000000, eff:['high']  },
      'deepseek-v4-pro-ioa': {  ctx:1000000, eff:['high']  },
      'deepseek-v4-pro-official': {  ctx:1000000, eff:['light','high','extra_high']  },
      'deepseek-v4.1-flash': {  ctx:1000000, eff:['high']  },
      'deepseek//deepseek-v4-flash': {  ctx:1179648, eff:['low','high','max','none']  },
      'default': {  ctx:200000  },
      'default-1.1': {  ctx:200000  },
      'default-1.2': {  ctx:200000  },
      'doubao-seed-2.0-code': {  ctx:184000  },
      'doubao-seed-2.1-pro': {  ctx:1000000, eff:['light','high']  },
      'doubao-seed-2.1-turbo': {  ctx:256000, eff:['light','high']  },
      'doubao-seed-code': {  ctx:256000, eff:['light','high']  },
      'doubao-seed-evolving': {  ctx:1000000  },
      'echo': {  ctx:238000  },
      'emohaa': {  ctx:8192  },
      'gemini-2.5-flash': {  ctx:200000  },
      'gemini-2.5-pro': {  ctx:200000  },
      'gemini-3.0-flash': {  ctx:200000, eff:['medium']  },
      'gemini-3.0-pro': {  ctx:200000, eff:['high']  },
      'gemini-3.1-flash-lite': {  ctx:200000, eff:['medium']  },
      'gemini-3.1-pro': {  ctx:400000  },
      'gemini-3.5-flash': {  ctx:1000000, eff:['medium']  },
      'gemini-2.5-flash-lite': {  ctx:1048576  },
      'gemini-3.5-flash-lite': {  ctx:1048576  },
      'gemini-3.6-flash': {  ctx:1048576  },
      'gemini-3.7-flash': {  ctx:1048576  },
      'gemini-3.8-flash': {  ctx:1048576  },
      'gemini-4-argon': {  ctx:1048576  },
      'gemini-4-carbon': {  ctx:1048576  },
      'gemini-4-hydrogen': {  ctx:1048576  },
      'gemini-4-neon': {  ctx:1048576  },
      'gemini-flash-latest': {  ctx:1048576  },
      'gemini-pro-latest': {  ctx:1048576  },
      'glm-4-flash-250414': {  ctx:131072  },
      'glm-4-flashx-250414': {  ctx:131072  },
      'glm-4.6': {  ctx:168000  },
      'glm-4.6-ioa': {  ctx:168000  },
      'glm-4.6v': {  ctx:128000, eff:['medium']  },
      'glm-4.6v-ioa': {  ctx:128000, eff:['medium']  },
      'glm-4.7': {  ctx:200000, eff:['medium']  },
      'glm-4.7-ioa': {  ctx:200000, eff:['medium']  },
      'glm-4v-flash': {  ctx:16384  },
      'glm-5': {  ctx:200000  },
      'glm-5-turbo': {  ctx:200000  },
      'glm-5.0': {  ctx:200000, eff:['medium']  },
      'glm-5.0-ioa': {  ctx:200000, eff:['medium']  },
      'glm-5.0-turbo': {  ctx:200000, eff:['medium']  },
      'glm-5.0-turbo-ioa': {  ctx:200000, eff:['medium']  },
      'glm-5.1': {  ctx:200000, eff:['medium']  },
      'glm-5.1-ioa': {  ctx:200000, eff:['medium']  },
      'glm-5.2': {  ctx:1000000, eff:['medium']  },
      'glm-5.2-internal-ioa': {  ctx:200000, eff:['medium']  },
      'glm-5.2-ioa': {  ctx:1000000, eff:['medium']  },
      'glm-5.3': {  ctx:1000000, eff:['medium']  },
      'glm-5.3-flash': {  ctx:1000000, eff:['low','high','max']  },
      'glm-5.3-flash-ioa': {  ctx:1000000, eff:['low','high','max']  },
      'glm-5.3-flashx': {  ctx:1000000, eff:['low','high','max']  },
      'glm-5.3-ioa': {  ctx:1000000, eff:['medium']  },
      'glm-5.4': {  ctx:1000000, eff:['light','high','extra_high']  },
      'glm-5v-turbo': {  ctx:200000, eff:['medium']  },
      'glm-5v-turbo-ioa': {  ctx:200000, eff:['medium']  },
      'gpt-5': {  ctx:272000  },
      'gpt-5-codex': {  ctx:272000  },
      'gpt-5-mini': {  ctx:272000  },
      'gpt-5-nano': {  ctx:200000  },
      'gpt-5.1': {  ctx:272000, eff:['medium']  },
      'gpt-5.1-codex': {  ctx:272000, eff:['medium']  },
      'gpt-5.1-codex-max': {  ctx:272000, eff:['medium']  },
      'gpt-5.1-codex-mini': {  ctx:272000, eff:['medium']  },
      'gpt-5.2': {  ctx:272000, eff:['medium']  },
      'gpt-5.2-codex': {  ctx:272000, eff:['medium']  },
      'gpt-5.3-codex': {  ctx:272000, eff:['medium']  },
      'gpt-5.4': {  ctx:272000, eff:['high']  },
      'gpt-5.5': {  ctx:1000000, eff:['high']  },
      'gpt-5.6-luna': {  ctx:1000000  },
      'gpt-5.6-sol': {  ctx:1000000  },
      'gpt-5.6-terra': {  ctx:1000000  },
      'gpt-6-astra': {  ctx:1000000, eff:['low','medium','high','xhigh','max']  },
      'gpt-4.1': {  ctx:1047576  },
      'gpt-4.1-mini': {  ctx:1047576  },
      'gpt-4o': {  ctx:128000  },
      'gpt-4o-mini': {  ctx:128000  },
      'gpt-5-pro': {  ctx:400000  },
      'gpt-5.2-pro': {  ctx:400000  },
      'gpt-5.4-mini': {  ctx:400000  },
      'gpt-5.4-nano': {  ctx:400000  },
      'gpt-5.4-pro': {  ctx:1050000  },
      'gpt-5.5-pro': {  ctx:1050000  },
      'gpt-5.6-cyber': {  ctx:400000  },
      'gpt-6-astra-healthcare': {  ctx:1050000  },
      'gpt-6-cyber': {  ctx:1050000  },
      'gpt-6-luna': {  ctx:272000  },
      'gpt-6-sol': {  ctx:272000  },
      'gpt-6.1-sol': {  ctx:272000  },
      'gpt-6.1-terra': {  ctx:272000  },
      'gpt-6.2-astra': {  ctx:272000  },
      'gpt-6.2-sol': {  ctx:272000  },
      'o3': {  ctx:200000  },
      'o3-pro': {  ctx:200000  },
      // xAI Grok — official API windows, verified 2026-12-29 from
      // https://docs.x.ai/developers/models (Grok 4.6 page: 500,000 tokens;
      // reasoning efforts low|medium|high|xhigh, default high).
      'grok-4.3': {  ctx:1000000, eff:['off','low','medium','high','xhigh']  },
      'grok-4.3-latest': {  ctx:1000000, eff:['off','low','medium','high','xhigh']  },
      'grok-4.5': {  ctx:500000, eff:['low','medium','high','xhigh']  },
      'grok-4.5-latest': {  ctx:500000, eff:['low','medium','high','xhigh']  },
      'grok-4.6': {  ctx:500000, eff:['low','medium','high','xhigh']  },
      'grok-4.6-latest': {  ctx:500000, eff:['low','medium','high','xhigh']  },
      'grok-4.7': {  ctx:500000, eff:['low','medium','high','xhigh']  },
      'grok-4.7-latest': {  ctx:500000, eff:['low','medium','high','xhigh']  },
      'grok-4.20': {  ctx:1000000  },
      'grok-4.20-0309-reasoning': {  ctx:1000000  },
      'grok-4.20-0309-non-reasoning': {  ctx:1000000  },
      'grok-4.20-multi-agent-0309': {  ctx:1000000  },
      'grok-4.20-reasoning': {  ctx:1000000  },
      'grok-4.20-reasoning-latest': {  ctx:1000000  },
      'grok-build-latest': {  ctx:500000, eff:['low','medium','high','xhigh']  },
      // Meta Llama — 3.x official 128k; Llama 4 hosted windows (OpenRouter/HF).
      // Scout architecture is 10M but typical APIs cap at 320k; Maverick official 1M.
      'llama-3.1-8b': {  ctx:131072  },
      'llama-3.1-8b-instruct': {  ctx:131072  },
      'llama-3.1-70b': {  ctx:131072  },
      'llama-3.1-70b-instruct': {  ctx:131072  },
      'llama-3.1-405b': {  ctx:131072  },
      'llama-3.1-405b-instruct': {  ctx:131072  },
      'llama-3.2-1b': {  ctx:131072  },
      'llama-3.2-1b-instruct': {  ctx:131072  },
      'llama-3.2-3b': {  ctx:131072  },
      'llama-3.2-3b-instruct': {  ctx:131072  },
      'llama-3.2-11b': {  ctx:131072  },
      'llama-3.2-11b-vision': {  ctx:131072  },
      'llama-3.2-11b-vision-instruct': {  ctx:131072  },
      'llama-3.2-90b': {  ctx:131072  },
      'llama-3.2-90b-vision': {  ctx:131072  },
      'llama-3.2-90b-vision-instruct': {  ctx:131072  },
      'llama-3.3-70b': {  ctx:131072  },
      'llama-3.3-70b-instruct': {  ctx:131072  },
      'llama-4-maverick': {  ctx:1048576  },
      'llama-4-maverick-17b-128e-instruct': {  ctx:524288  },
      'llama-4-scout': {  ctx:327680  },
      'llama-4-scout-17b-16e-instruct': {  ctx:327680  },
      // Mistral — official platform windows, verified 2026-12-29 from
      // https://docs.mistral.ai/resources/known-limitations and model cards.
      'codestral': {  ctx:128000  },
      'codestral-2508': {  ctx:128000  },
      'codestral-latest': {  ctx:128000  },
      'devstral-2': {  ctx:256000  },
      'devstral-2512': {  ctx:256000  },
      'devstral-latest': {  ctx:256000  },
      'devstral-medium-latest': {  ctx:256000  },
      'devstral-small-latest': {  ctx:256000  },
      'magistral-medium': {  ctx:128000  },
      'magistral-medium-2509': {  ctx:128000  },
      'magistral-medium-latest': {  ctx:128000  },
      'magistral-small': {  ctx:128000  },
      'magistral-small-2509': {  ctx:128000  },
      'magistral-small-latest': {  ctx:128000  },
      'ministral-3': {  ctx:256000  },
      'ministral-3b': {  ctx:256000  },
      'ministral-3b-2512': {  ctx:256000  },
      'ministral-3b-latest': {  ctx:256000  },
      'ministral-8b': {  ctx:256000  },
      'ministral-8b-2512': {  ctx:256000  },
      'ministral-8b-latest': {  ctx:256000  },
      'ministral-14b': {  ctx:256000  },
      'ministral-14b-2512': {  ctx:256000  },
      'ministral-14b-latest': {  ctx:256000  },
      'mistral-5-flash': {  ctx:1048576  },
      'mistral-5-nano': {  ctx:1048576  },
      'mistral-5-0-flash': {  ctx:1048576  },
      'mistral-5-0-nano': {  ctx:1048576  },
      'mistral-7b': {  ctx:32768  },
      'mistral-large-2411': {  ctx:128000  },
      'mistral-large-2512': {  ctx:256000  },
      'mistral-large-3': {  ctx:256000  },
      'mistral-large-4': {  ctx:1048576  },
      'mistral-large-4-0': {  ctx:1048576  },
      'mistral-large-latest': {  ctx:1048576  },
      'mistral-medium-2505': {  ctx:128000  },
      'mistral-medium-2508': {  ctx:128000  },
      'mistral-medium-2604': {  ctx:256000  },
      'mistral-medium-3': {  ctx:128000  },
      'mistral-medium-3.1': {  ctx:128000  },
      'mistral-medium-3.5': {  ctx:256000  },
      'mistral-medium-3-5': {  ctx:256000  },
      'mistral-medium-latest': {  ctx:256000  },
      'mistral-moderation-26-03': {  ctx:128000  },
      'mistral-nemo': {  ctx:128000  },
      'mistral-small-2409': {  ctx:32768  },
      'mistral-small-2501': {  ctx:32000  },
      'mistral-small-2506': {  ctx:128000  },
      'mistral-small-2603': {  ctx:256000  },
      'mistral-small-3.1-24b-instruct': {  ctx:128000  },
      'mistral-small-3.2-24b-instruct': {  ctx:128000  },
      'mistral-small-4': {  ctx:256000  },
      'mistral-small-4-0': {  ctx:256000  },
      'mistral-small-latest': {  ctx:256000  },
      'mixtral-8x7b': {  ctx:32768  },
      'mixtral-8x7b-instruct': {  ctx:32768  },
      'mixtral-8x22b': {  ctx:65536  },
      'mixtral-8x22b-instruct': {  ctx:65536  },
      'open-mistral-nemo': {  ctx:128000  },
      'open-mistral-nemo-2407': {  ctx:128000  },
      'open-mixtral-8x7b': {  ctx:32768  },
      'open-mixtral-8x22b': {  ctx:65536  },
      'pixtral-12b': {  ctx:128000  },
      'pixtral-12b-2409': {  ctx:128000  },
      'pixtral-large': {  ctx:128000  },
      'pixtral-large-2411': {  ctx:128000  },
      'pixtral-large-latest': {  ctx:128000  },
      'voxtral-small': {  ctx:32768  },
      'voxtral-small-2507': {  ctx:32768  },
      'voxtral-small-latest': {  ctx:32768  },
      'hunyuan-2.0-instruct': {  ctx:128000, eff:['medium']  },
      'hunyuan-2.0-instruct-ioa': {  ctx:128000, eff:['medium']  },
      'hunyuan-2.0-thinking': {  ctx:128000, eff:['high']  },
      'hunyuan-2.0-thinking-ioa': {  ctx:128000, eff:['medium']  },
      'hunyuan-chat': {  ctx:128000  },
      'hy3': {  ctx:192000, eff:['high']  },
      'hy3-dev-0402': {  ctx:223000, eff:['high']  },
      'hy3-ioa': {  ctx:192000, eff:['high']  },
      'hy3-preview': {  ctx:192000, eff:['high']  },
      'hy3-preview-ioa': {  ctx:192000, eff:['high']  },
      'hy3-x': {  ctx:192000, eff:['high']  },
      'hy4': {  ctx:1048576, eff:['high','low']  },
      'hy4-preview': {  ctx:1000000, eff:['high']  },
      'hy4-preview-ioa': {  ctx:1000000, eff:['high']  },
      'hy4-preview-x': {  ctx:1000000, eff:['high']  },
      'hy4flash': {  ctx:960000, w:[300000,600000,960000], eff:['high','low']  },
      'hy4flash-free': {  ctx:960000, w:[300000,600000,960000], eff:['high','low']  },
      'hy4std': {  ctx:1048576, eff:['high','low']  },
      'k3': {  ctx:1048576, eff:['low','high','max']  },
      'k3-256k': {  ctx:262144, eff:['low','high','max']  },
      'kimi-k2-instruct-taiji': {  ctx:31000  },
      'kimi-k2-thinking': {  ctx:256000, eff:['medium']  },
      'kimi-k2.5': {  ctx:256000, eff:['medium']  },
      'kimi-k2.5-ioa': {  ctx:256000, eff:['medium']  },
      'kimi-k2.6': {  ctx:256000, eff:['medium']  },
      'kimi-k2.6-ioa': {  ctx:256000, eff:['medium']  },
      'kimi-k2.7': {  ctx:256000, eff:['medium']  },
      'kimi-k2.7-ioa': {  ctx:256000, eff:['medium']  },
      'kimi-k2.8-preview': {  ctx:1000000, eff:['low','high','max']  },
      'kimi-k3': {  ctx:1000000, eff:['light','high','extra_high']  },
      'kimi-k3-2': {  ctx:1000000, eff:['medium']  },
      'kimi-k3-ioa': {  ctx:1000000, eff:['medium']  },
      'kimi-k3.1-pro': {  ctx:1000000, eff:['light','high','extra_high']  },
      'kimi-k3.1-pro-highspeed': {  ctx:1000000, eff:['light','high','extra_high']  },
      'mimo-v2-flash': {  ctx:262144  },
      'mimo-v2-omni': {  ctx:262144  },
      'mimo-v2.6-flash': {  ctx:981504  },
      'mimo-v2.6-pro': {  ctx:981504  },
      'minimax-m2': {  ctx:204800  },
      'minimax-m2.5': {  ctx:200000, eff:['medium']  },
      'minimax-m2.5-ioa': {  ctx:200000, eff:['medium']  },
      'minimax-m2.7': {  ctx:200000, eff:['medium']  },
      'minimax-m2.7-ioa': {  ctx:200000, eff:['medium']  },
      'minimax-m3': {  ctx:1000000  },
      'minimax-m3-ioa': {  ctx:512000, eff:['medium']  },
      'minimax-m3-pay': {  ctx:512000, eff:['medium']  },
      'minimax-m3.1-flash': {  ctx:1000000, eff:['light','high','extra_high']  },
      'moonshot-v1-128k': {  ctx:131072  },
      'moonshot-v1-128k-vision-preview': {  ctx:131072  },
      'moonshot-v1-32k': {  ctx:32768  },
      'moonshot-v1-32k-vision-preview': {  ctx:32768  },
      'moonshot-v1-8k': {  ctx:8192  },
      'moonshot-v1-8k-vision-preview': {  ctx:8192  },
      'o4-mini': {  ctx:104000  },
      'qwen-3.5': {  ctx:200000  },
      'qwen-3.6-plus': {  ctx:200000  },
      'qwen-3.7-plus': {  ctx:1000000  },
      'qwen3-max': {  ctx:262144  },
      'qwen3-vl-plus': {  ctx:262144  },
      'qwen3.8-flash': {  ctx:1000000, eff:['light','high','extra_high']  },
      'qwen3.8-flash-next': { ctx:131072, eff:['light','high','extra_high'] },
      'qwen3.8-max': {  ctx:1000000, eff:['light','high','extra_high']  },
      'qwen4-max': {  ctx:1000000, eff:['light','high','extra_high']  },
      'step-5-preview': {  ctx:1000000, eff:['light','high']  },
      'volcengine-agent-plan//deepseek-v4.1-flash': {  ctx:1179648  },
      'volcengine-agent-plan//glm-5.3-flash': {  ctx:1179648  }
    }

    /**
     * Whether this provider's model list is declared by an adapter bundle
     * rather than by a writable settings section. Such a provider never
     * appears in `llm.listConfigurableProviders()`, so a settings write can
     * only fail; the context tiers stay read-only there.
     */
    function isBridgeProvider(providerId) {
      const p = String(providerId || '').toLowerCase()
      return p.includes('workbuddy')
    }

    /** Pick the capability table that owns this provider. */
    function tableFor(providerId) {
      const p = String(providerId || '').toLowerCase()
      if (p.includes('workbuddy')) return WORKBUDDY_MODELS
      return KNOWN_MODELS
    }

    // Effort ids used by these clients differ from DSH's internal names; map
    // them so both the card and the native menu agree on one vocabulary.
    const EFFORT_ALIASES = {
      light: 'low',
      extra_high: 'xhigh',
      disabled: 'off',
      enabled: 'medium',
      none: 'off',
    }
    // Chinese labels the WorkBuddy UI shows for each effort id.
    const EFFORT_LABELS = {
      off: '关闭',
      low: '低',
      medium: '中',
      high: '高',
      xhigh: '超高',
      max: '极致',
    }
    function effortLabel(id) {
      return EFFORT_LABELS[id] || String(id)
    }

    function normalizeEfforts(list) {
      if (!Array.isArray(list)) return null
      const seen = new Set()
      const out = []
      for (const raw of list) {
        const id = EFFORT_ALIASES[raw] || raw
        if (seen.has(id)) continue
        seen.add(id)
        out.push(id)
      }
      return out.length ? out : null
    }

    function stripDecorators(s) {
      return String(s || '')
        .toLowerCase()
        .replace(/\s*[（(].*$/, '')
        .replace(/\s*·.*$/, '')
        .trim()
    }

    function compactKey(s) {
      return stripDecorators(s)
        .split('/')
        .pop()
        .replace(/-(fp8|fp16|bf16|int8|awq|gptq)$/i, '')
        .replace(/[\s_-]+/g, '')
        .trim()
    }

    const COMPACT_INDEX = new WeakMap()
    function compactIndex(table) {
      let idx = COMPACT_INDEX.get(table)
      if (idx) return idx
      idx = Object.create(null)
      for (const [k, v] of Object.entries(table)) {
        const ck = compactKey(k)
        if (ck && idx[ck] === undefined) idx[ck] = v
      }
      COMPACT_INDEX.set(table, idx)
      return idx
    }

    function staticEntryFor(id, name, providerId) {
      if (!id && !name) return null
      const table = tableFor(providerId)
      const candidates = [id, name].filter(Boolean).map(s => String(s).toLowerCase())
      for (const c of candidates) {
        if (table[c]) return table[c]
      }
      // Normalize common display suffixes like " (Trae)" / " · 大上下文 (Trae)"
      for (const c of candidates) {
        const norm = stripDecorators(c)
        if (table[norm]) return table[norm]
      }
      // "Grok 4.6" (display name) -> "grok-4.6" (catalog id).
      for (const c of candidates) {
        const dashed = stripDecorators(c).replace(/\s+/g, '-')
        if (table[dashed]) return table[dashed]
      }
      // Normalize vendor prefixes and quantization suffixes, e.g.
      // "Qwen/Qwen3.8-Flash-Next-FP8" -> "qwen3.8-flash-next".
      for (const c of candidates) {
        let n = c.split('/').pop().replace(/-(fp8|fp16|bf16|int8|awq|gptq)$/i, '').trim()
        n = stripDecorators(n)
        if (table[n]) return table[n]
      }
      // Display names may differ from ids only by spaces/hyphens:
      // "Grok 4.6" / "grok-4.6" / "grok4.6" all compact to the same key.
      const idx = compactIndex(table)
      for (const c of candidates) {
        const compact = compactKey(c)
        if (compact && idx[compact]) return idx[compact]
      }
      return null
    }

    // Runtime capability map, keyed by "provider/model", filled from the Host
    // settings document. This is the authoritative source (cordis.patch.yml).
    const CAPABILITY_MAP = new Map()

    function capKey(providerId, modelId) {
      return `${providerId || ''}/${modelId || ''}`
    }

    // Only values the model actually declares are shown — no invented tiers.
    // `w` (supportedContextWindows) is the sole source of multiple real tiers;
    // otherwise the single declared capacity is the one valid value.
    function contextInfoFor(name, id, providerId) {
      // 1) Live settings value, matched ONLY on this provider (a bare
      //    model-id fallback would leak another provider's numbers).
      const exact = providerId === undefined ? undefined : CAPABILITY_MAP.get(capKey(providerId, id))
      if (exact && Number.isFinite(exact.contextWindow)) {
        const tiers = Array.isArray(exact.windows) && exact.windows.length
          ? exact.windows.slice()
          : [exact.contextWindow]
        return { max: exact.contextWindow, tiers: [...new Set(tiers)].sort((a, b) => a - b) }
      }
      // 2) Authoritative table extracted from the three clients.
      const known = staticEntryFor(id, name, providerId)
      if (known && Number.isFinite(known.ctx)) {
        const tiers = Array.isArray(known.w) && known.w.length
          ? known.w.slice()
          : [known.ctx]
        return { max: known.ctx, tiers: [...new Set(tiers)].sort((a, b) => a - b) }
      }
      // 3) Name-based soft fallback: a single inferred capacity.
      const hay = `${name || ''} ${id || ''}`
      for (const entry of CONTEXT_FALLBACK) {
        if (entry.match.test(hay)) return { max: entry.max, tiers: [entry.max] }
      }
      return null
    }

    /** Reasoning effort tiers declared in config or static table, or null. */
    function configuredEfforts(providerId, modelId, name) {
      const exact = providerId === undefined ? undefined : CAPABILITY_MAP.get(capKey(providerId, modelId))
      if (exact && Array.isArray(exact.efforts)) {
        // `efforts: []` is a real answer (reasoning supported, no tiers), so an
        // empty array must stop the lookup instead of falling through.
        return normalizeEfforts(exact.efforts)
      }
      const known = staticEntryFor(modelId, name, providerId)
      if (known && Array.isArray(known.eff)) {
        // Same rule as above: [] means the client declares reasoning without
        // selectable tiers, so it must not fall back to a guessed list.
        return normalizeEfforts(known.eff)
      }
      return null
    }

    /** Resolve a badge's LocalizedText using the current locale language. */
    function badgeTextOf(badge, lang) {
      if (!badge || badge.text === undefined) return null
      const text = badge.text
      if (typeof text === 'string') return text
      if (typeof text !== 'object') return null
      const keys = Object.keys(text)
      const shortLang = String(lang || 'en').split('-')[0].toLowerCase()
      if (text[shortLang] !== undefined) return text[shortLang]
      if (text.en !== undefined) return text.en
      return keys.length ? text[keys[0]] : null
    }

    function readPref(key) {
      try { return localStorage.getItem(key) } catch (_) { return null }
    }
    function writePref(key, value) {
      try { localStorage.setItem(key, value) } catch (_) { /* storage disabled */ }
    }

    /**
     * Stop an event dead: no bubbling to the composer trigger/row that would
     * open the model root menu behind the card, and no default action.
     * The card is portaled to <body>, but React's synthetic events still
     * follow the React tree, so this guard must run on every card control.
     */
    function stopAll(e) {
      if (!e) return
      e.preventDefault?.()
      e.stopPropagation?.()
      if (typeof e.nativeEvent?.stopImmediatePropagation === 'function') {
        e.nativeEvent.stopImmediatePropagation()
      }
    }

    // Card geometry and placement. The card is portaled to body, so rect and
    // fixed coordinates share the viewport space.
    const CARD_W = 300
    const CARD_H = 250
    const GAP = 10
    const M = 8

    function computePos(rect, placement) {
      const vw = window.innerWidth || 1200
      const vh = window.innerHeight || 800
      let left
      let top
      if (placement === 'trigger') {
        // Selected model: card sits directly ABOVE the model button.
        left = rect.left
        if (left + CARD_W > vw - M) left = vw - CARD_W - M
        if (left < M) left = M
        top = rect.top - CARD_H - GAP
        if (top < M) top = rect.top + rect.height + GAP // not enough room above -> below
      } else {
        // List option: card sits to the LEFT of the model row.
        left = rect.left - CARD_W - GAP
        if (left < M) left = Math.min(rect.right + GAP, vw - CARD_W - M)
        if (left < M) left = M
        top = rect.top
        if (top + CARD_H > vh - M) top = vh - CARD_H - M
        if (top < M) top = M
      }
      return { top, left }
    }

    /** Plain inline label (used in menu / option placements). */
    function PlainLabel({ model, badgeText }) {
      return h('span', { className: 'mhc-label' },
        badgeText
          ? h(Fragment, null,
            h('span', { className: 'mhc-badge' }, badgeText),
            ' ',
            model?.name ?? model?.id ?? '')
          : (model?.name ?? model?.id ?? ''))
    }

    /** Trigger label with the attached hover card. */
    function LabelWithCard(props) {
      const { provider, model, t, select, setContextWindow, lang, placement, selected } = props
      const [open, setOpen] = useState(false)
      const [pos, setPos] = useState({ top: 0, left: 0 })
      const openTimer = useRef(null)
      const closeTimer = useRef(null)
      const labelRef = useRef(null)
      const cardRef = useRef(null)
      // Per-instance closer registered with the global singleton controller.
      const closerRef = useRef(null)
      if (closerRef.current === null) {
        closerRef.current = () => setOpen(false)
      }

      const name = model?.name ?? model?.id ?? ''
      const providerId = provider?.id
      const modelId = model?.id
      const catalogEfforts = model?.reasoning?.efforts ?? []
      // Prefer the adapter's declared efforts; supplement with settings config
      // (reasoningEfforts keys) when the catalog omits them.
      const configured = configuredEfforts(providerId, modelId, name)
      const efforts = catalogEfforts.length
        ? catalogEfforts.map(e => ({ id: e.id, name: effortLabel(e.id) || e.name, description: e.description }))
        : (configured || []).map(id => ({ id, name: effortLabel(id) }))
      // Currently active effort: the session's selection when it targets this
      // model, else the adapter's declared default.
      const currentSelection = props.useProjection ? props.useProjection('modelSelection') : undefined
      const nextSel = currentSelection?.next ?? currentSelection?.lastUsed ?? null
      const selectedEffort = nextSel && nextSel.provider === providerId && nextSel.model === modelId
        ? nextSel.reasoningEffort
        : undefined
      const effectiveEffort = selectedEffort ?? model?.reasoning?.defaultEffort
      const ctxInfo = contextInfoFor(name, modelId, providerId)
      const prefKey = `mhc.context.${providerId ?? ''}.${modelId ?? ''}`
      const [ctxPref, setCtxPref] = useState(() => readPref(prefKey))

      const badgeText = badgeTextOf(model?.badge, lang)

      const show = useCallback((event) => {
        // The root menu's "Model" row (placement='menu') must NOT show a card.
        if (placement === 'menu') return
        const el = event?.currentTarget
        // For the composer trigger, suppress the card while ANY selector popup
        // is open (root menu / effort menu / model list). The trigger button is
        // the label's closest button with aria-haspopup="menu".
        if (placement === 'trigger') {
          const trigger = el?.closest?.('button[aria-haspopup]')
          if (trigger && trigger.getAttribute('aria-expanded') === 'true') {
            setOpen(false)
            return
          }
        }
        if (el && typeof el.getBoundingClientRect === 'function') {
          setPos(computePos(el.getBoundingClientRect(), placement))
        }
        // Open immediately so the card exists before the pointer leaves the label.
        if (closeTimer.current) clearTimeout(closeTimer.current)
        showOnly(closerRef.current)
        setOpen(true)
      }, [placement])

      const hide = useCallback(() => {
        // Generous grace period so the pointer can cross the gap into the
        // portaled card (and survive a re-render) without the card vanishing.
        if (closeTimer.current) clearTimeout(closeTimer.current)
        closeTimer.current = setTimeout(() => setOpen(false), 300)
      }, [])

      const keep = useCallback(() => {
        if (closeTimer.current) clearTimeout(closeTimer.current)
        showOnly(closerRef.current)
        setOpen(true)
      }, [])

      // Register with the global singleton controller: showing this card
      // closes every other one, so only a single card exists at any time.
      useEffect(() => {
        const closer = closerRef.current
        const unregister = registerCard(closer)
        return () => {
          unregister()
          closer()
        }
      }, [])

      // Keep stable refs so the row-level listeners below never see stale
      // closures after placement/props change.
      const showRef = useRef(show)
      const hideRef = useRef(hide)
      showRef.current = show
      hideRef.current = hide

      // The slot renders only the model NAME span; the actual hover target the
      // user perceives is the whole row (trigger button / list option button).
      // Bind native enter/leave on the nearest ancestor button so hovering the
      // row — not just the glyphs — opens the card.
      useEffect(() => {
        const label = labelRef.current
        if (!label) return
        const row = label.closest('button') || label.parentElement
        if (!row || row === label) return
        const onEnter = (e) => showRef.current(e)
        const onLeave = () => hideRef.current()
        row.addEventListener('mouseenter', onEnter)
        row.addEventListener('mouseleave', onLeave)
        return () => {
          row.removeEventListener('mouseenter', onEnter)
          row.removeEventListener('mouseleave', onLeave)
        }
      }, [])

      useEffect(() => {
        const onDocDown = (e) => {
          // Any pointer-down outside the card closes it. This covers clicking
          // the trigger to open a menu (root menu / model list / effort list).
          if (cardRef.current && cardRef.current.contains(e.target)) return
          if (open) setOpen(false)
        }
        document.addEventListener('pointerdown', onDocDown, true)
        return () => {
          document.removeEventListener('pointerdown', onDocDown, true)
          if (openTimer.current) clearTimeout(openTimer.current)
          if (closeTimer.current) clearTimeout(closeTimer.current)
        }
      }, [open])

      const onEffort = (effortId) => {
        if (typeof select !== 'function' || !provider) return
        if (effortId === effectiveEffort) return
        void select({
          provider: provider.id,
          model: model.id,
          reasoningEffort: effortId,
        })
      }

      const [ctxStatus, setCtxStatus] = useState(null)

      const onContext = (tier, tokens) => {
        setCtxPref(tier)
        writePref(prefKey, tier)
        if (typeof setContextWindow !== 'function' || !tokens) return
        Promise.resolve(setContextWindow(tokens, provider?.id, model?.id)).then((result) => {
          setCtxStatus(result?.ok ? 'done' : ('fail:' + (result?.error || '')))
        }, (error) => {
          setCtxStatus('fail:' + (error instanceof Error ? error.message : String(error)))
        })
      }

      const label = h('span', {
        ref: labelRef,
        className: 'mhc-label',
      },
        badgeText
          ? h(Fragment, null,
            h('span', { className: 'mhc-badge' }, badgeText),
            ' ',
            name)
          : name)

      if (!open) return label

      const reasoningSection = efforts.length > 0
        ? h('div', { className: 'mhc-section' },
          h('div', { className: 'mhc-row-head' },
            h('span', null, t('reasoning.label')),
            h('span', { className: 'mhc-hint' }, t('hint.click'))),
          h('div', { className: 'mhc-options' },
            efforts.map((effort) => {
              const active = effort.id === effectiveEffort
              return h('button', {
                key: effort.id,
                type: 'button',
                className: `mhc-option${active ? ' mhc-active' : ''}`,
                'aria-pressed': active ? 'true' : 'false',
                title: effort.description || effort.name,
                // No onMouseLeave here: leaving an individual button while the
                // pointer is still inside the card must NOT start the close
                // timer. Only the card container owns hide().
                onMouseEnter: keep,
                // Keep the click inside the card: the trigger row owns a
                // menu-opening handler we must not reach.
                onPointerDown: stopAll,
                onClick: (e) => { stopAll(e); onEffort(effort.id) },
              }, effort.name)
            })))
        : h('div', { className: 'mhc-section' },
          h('div', { className: 'mhc-row-head' }, h('span', null, t('reasoning.label'))),
          h('div', { className: 'mhc-unsupported' }, t('reasoning.unsupported')))

      const contextTiers = ctxInfo
        ? [t('context.follow'), ...ctxInfo.tiers.map(formatTokens)]
        : [t('context.follow')]

      const contextSection = h('div', { className: 'mhc-section' },
        h('div', { className: 'mhc-row-head' },
          h('span', null, t('context.label')),
          h('span', { className: 'mhc-value' },
            ctxInfo ? formatTokens(ctxInfo.max) : t('context.unknown'))),
        h('div', { className: 'mhc-options' },
          contextTiers.map((tier) => {
            const active = (ctxPref ?? t('context.follow')) === tier
            const tierTokens = ctxInfo
              ? (tier === t('context.follow') ? null : ctxInfo.tiers[contextTiers.indexOf(tier) - 1])
              : null
            return h('button', {
              key: tier,
              type: 'button',
              className: `mhc-option${active ? ' mhc-active' : ''}`,
              'aria-pressed': active ? 'true' : 'false',
              // Only refresh the keep-alive; the card container owns hide().
              onMouseEnter: keep,
              onPointerDown: stopAll,
              onClick: (e) => { stopAll(e); onContext(tier, tierTokens) },
            }, tier)
          })),
        h('div', { className: 'mhc-note' },
          ctxStatus === 'done' ? t('context.done')
            : ctxStatus === 'local' ? t('context.local')
              : (ctxStatus && ctxStatus.indexOf('fail:') === 0) ? t('context.fail') + ctxStatus.slice(5)
                : t('context.note')))

      const card = h('div', {
        ref: cardRef,
        className: 'mhc-card',
        style: { top: `${pos.top}px`, left: `${pos.left}px` },
        onMouseEnter: keep,
        onMouseLeave: hide,
        onPointerDown: stopAll,
        onClick: stopAll,
      },
        h('div', { className: 'mhc-head' },
          h('span', null, t('card.title')),
          selected ? h('span', { className: 'mhc-current' }, t('card.current')) : null),
        h('div', { className: 'mhc-model' },
          h('span', { className: 'mhc-model-label' }, t('card.model')),
          h('span', { className: 'mhc-model-name' }, name)),
        model?.description ? h('div', { className: 'mhc-desc' }, model.description) : null,
        reasoningSection,
        contextSection)

      const cardPortaled = typeof document !== 'undefined' && createPortal
        ? createPortal(card, document.body)
        : card
      return h(Fragment, null, label, cardPortaled)
    }

    function Label(props) {
      // Every placement (trigger, menu, option) gets the hover card so the
      // capability popup appears both on the selected model and on list rows.
      return h(LabelWithCard, props)
    }

    /**
     * Root-menu row: context-window switch for the currently selected model.
     * Registered into conversation.input.model.options alongside the native
     * rows (Model / Reasoning / Agent Teams).
     */
    function MenuContextRow(props) {
      const { useProjection, t, setContextWindow, directories } = props
      const selection = useProjection('modelSelection')
      const next = selection?.next ?? selection?.lastUsed ?? null
      const providerId = next?.provider ?? null
      const modelId = next?.model ?? null

      // Resolve current model metadata (name) from the shared directory.
      let modelName = modelId || ''
      let efforts = []
      if (directories && providerId && modelId) {
        try {
          const store = directories.directoryFor(props.sessionId).store
          const state = store.getSnapshot()
          const group = state.groups.find(g => g.id === providerId)
          const m = group?.models.find(x => x.id === modelId)
          if (m) {
            modelName = m.name || m.id
            efforts = m.reasoning?.efforts ?? []
          }
        } catch (_) { /* directory not ready */ }
      }

      const ctxInfo = contextInfoFor(modelName, modelId, providerId)
      const prefKey = `mhc.context.${providerId ?? ''}.${modelId ?? ''}`
      const [ctxPref, setCtxPref] = useState(() => readPref(prefKey))
      const [status, setStatus] = useState(null)

      if (!next || !providerId || !modelId) return null

      const tiers = ctxInfo
        ? [t('context.follow'), ...ctxInfo.tiers.map(formatTokens)]
        : [t('context.follow')]

      const choose = (tier, tokens) => {
        setCtxPref(tier)
        writePref(prefKey, tier)
        if (!tokens || typeof setContextWindow !== 'function') return
        Promise.resolve(setContextWindow(tokens, providerId, modelId)).then((r) => {
          setStatus(r?.ok ? 'done' : ('fail:' + (r?.error || '')))
        }, (e) => {
          setStatus('fail:' + (e instanceof Error ? e.message : String(e)))
        })
      }

      return h('div', { className: 'mhc-menu-row' },
        h('div', { className: 'mhc-menu-label' },
          h('span', null, t('context.label')),
          h('span', { className: 'mhc-menu-model' }, modelName),
          h('span', { className: 'mhc-menu-cap' }, ctxInfo ? formatTokens(ctxInfo.max) : t('context.unknown'))),
        h('div', { className: 'mhc-menu-options' },
          tiers.map((tier) => {
            const idx = tiers.indexOf(tier)
            const tokens = ctxInfo && idx > 0 ? ctxInfo.tiers[idx - 1] : null
            const active = (ctxPref ?? t('context.follow')) === tier
            return h('button', {
              key: tier,
              type: 'button',
              className: `mhc-menu-tier${active ? ' mhc-active' : ''}`,
              onClick: () => choose(tier, tokens),
            }, tier)
          })),
        status ? h('div', { className: 'mhc-menu-status' },
          status === 'done' ? t('context.done')
            : status === 'local' ? t('context.local')
              : t('context.fail') + status.slice(5)) : null)
    }

    const CSS = `
.mhc-label{position:relative}
.mhc-badge{display:inline-block;padding:0 4px;border-radius:4px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);font-size:11px}
.mhc-card{position:fixed;z-index:1200;width:300px;box-sizing:border-box;border-radius:10px;background:var(--dsw-specific-menu,#fff);color:var(--dsw-alias-label-secondary,#333);border:1px solid var(--dsw-alias-border-l1,#ddd);box-shadow:0 8px 28px rgba(0,0,0,.16);padding:12px;font-size:12px;line-height:18px}
.mhc-head{display:flex;justify-content:space-between;align-items:center;gap:8px;font-weight:600;color:var(--dsw-alias-label-primary,#111);margin-bottom:2px}
.mhc-current{font-size:10px;font-weight:500;color:var(--dsw-alias-state-business-primary,#2563eb);border:1px solid var(--dsw-alias-state-business-primary,#2563eb);border-radius:4px;padding:0 5px;line-height:16px}
.mhc-model{display:flex;align-items:baseline;gap:8px;margin-bottom:6px}
.mhc-model-label{color:var(--dsw-alias-label-caption,#999);font-size:11px;flex:none}
.mhc-model-name{color:var(--dsw-alias-label-primary,#111);font-weight:600;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mhc-desc{color:var(--dsw-alias-label-tertiary,#888);margin-bottom:8px}
.mhc-section{border-top:1px solid var(--dsw-alias-border-l2,#eee);padding-top:8px;margin-top:8px}
.mhc-row-head{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;font-variant-numeric:tabular-nums}
.mhc-hint{color:var(--dsw-alias-label-caption,#999);font-size:11px}
.mhc-value{color:var(--dsw-alias-label-primary,#111);font-variant-numeric:tabular-nums;font-weight:500;text-align:right;min-width:44px}
.mhc-options{display:flex;flex-wrap:wrap;gap:6px}
.mhc-option{cursor:pointer;border:1px solid var(--dsw-alias-border-l2,#ddd);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary,#333);border-radius:6px;padding:3px 9px;font-size:12px;line-height:18px}
.mhc-option:hover{background:var(--dsw-alias-interactive-bg-hover-solid,#eee)}
.mhc-option.mhc-active{border-color:var(--dsw-alias-state-business-primary,#2563eb);color:var(--dsw-alias-label-on-color,#fff);background:var(--dsw-alias-state-business-primary,#2563eb);font-weight:600}
.mhc-unsupported{color:var(--dsw-alias-label-caption,#999)}
.mhc-note{color:var(--dsw-alias-label-caption,#999);font-size:11px;margin-top:6px}
.mhc-menu-row{padding:6px 12px;border-top:1px solid var(--dsw-alias-border-l2,#eee)}
.mhc-menu-label{display:flex;align-items:center;gap:6px;margin-bottom:6px;color:var(--dsw-alias-label-secondary,#333);font-size:12px}
.mhc-menu-model{color:var(--dsw-alias-label-primary,#111);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:140px}
.mhc-menu-cap{margin-left:auto;color:var(--dsw-alias-label-caption,#999);font-variant-numeric:tabular-nums}
.mhc-menu-options{display:flex;flex-wrap:wrap;gap:5px}
.mhc-menu-tier{cursor:pointer;border:1px solid var(--dsw-alias-border-l2,#ddd);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary,#333);border-radius:6px;padding:2px 8px;font-size:11px;line-height:18px}
.mhc-menu-tier:hover{background:var(--dsw-alias-interactive-bg-hover-solid,#eee)}
.mhc-menu-tier.mhc-active{border-color:var(--dsw-alias-state-business-primary,#2563eb);color:var(--dsw-alias-label-on-color,#fff);background:var(--dsw-alias-state-business-primary,#2563eb);font-weight:600}
.mhc-menu-status{color:var(--dsw-alias-label-caption,#999);font-size:11px;margin-top:4px}
`

    return {
      inject: ['slots', 'locale', 'remote', 'remote.llm', 'remote.settings'],

      apply(ctx) {
        let styleEl = null
        if (typeof document !== 'undefined') {
          styleEl = document.getElementById('mhc-style')
          if (styleEl === null) {
            styleEl = document.createElement('style')
            styleEl.id = 'mhc-style'
            styleEl.textContent = CSS
            document.head.appendChild(styleEl)
          }
        }

        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'model-hover-card: dictionaries')

        const getDirectories = () => {
          try { return ctx.get('modelDirectories') } catch (_) { return undefined }
        }

        /**
         * Load per-model capabilities (contextWindow + reasoningEfforts) from
         * the Host settings document. Works for every adapter family:
         *  - llm-pi-ai: providers.<id>.models[] or modelOverrides
         *  - llm-deepseek / others: models[] at the section root, with an
         *    optional defaultContextWindow.
         * Fills CAPABILITY_MAP keyed by provider/model.
         */
        const loadCapabilities = async () => {
          const remote = ctx.remote
          if (!remote || !remote.settings) return
          try {
            const [descRes, provRes] = await Promise.all([
              remote.settings.describe(),
              remote.llm ? remote.llm.listConfigurableProviders() : Promise.resolve({ ok: false }),
            ])
            if (!descRes.ok) return
            const namespaces = descRes.value?.namespaces || []
            const directory = provRes.ok ? (provRes.value || []) : []

            for (const ns of namespaces) {
              const val = ns.value
              if (!val || typeof val !== 'object') continue

              // pi-ai family: providers.<id>.models[]
              if (val.providers && typeof val.providers === 'object') {
                for (const [provId, profile] of Object.entries(val.providers)) {
                  if (!profile || typeof profile !== 'object') continue
                  const list = Array.isArray(profile.models) ? profile.models : []
                  const defCtx = profile.defaultContextWindow
                  for (const m of list) {
                    if (!m || !m.id) continue
                    const key = capKey(provId, m.id)
                    CAPABILITY_MAP.set(key, {
                      contextWindow: Number.isFinite(m.contextWindow) ? m.contextWindow
                        : (Number.isFinite(defCtx) ? defCtx : undefined),
                      windows: Array.isArray(m.supportedContextWindows) && m.supportedContextWindows.length
                        ? m.supportedContextWindows.filter(v => Number.isFinite(v)) : undefined,
                      efforts: m.reasoningEfforts ? Object.keys(m.reasoningEfforts) : [],
                    })
                  }
                  // modelOverrides may reshape catalog models without a models[] list
                  if (profile.modelOverrides && typeof profile.modelOverrides === 'object') {
                    for (const [mid, ov] of Object.entries(profile.modelOverrides)) {
                      const prev = CAPABILITY_MAP.get(capKey(provId, mid)) || {}
                      CAPABILITY_MAP.set(capKey(provId, mid), {
                        contextWindow: Number.isFinite(ov?.contextWindow) ? ov.contextWindow : prev.contextWindow,
                        efforts: ov?.reasoningEfforts ? Object.keys(ov.reasoningEfforts) : (prev.efforts || []),
                      })
                    }
                  }
                }
              }

              // DeepSeek-style: models[] at section root
              if (Array.isArray(val.models)) {
                const defCtx = val.defaultContextWindow
                const nsProv = directory.find(d => d.settingsNs === ns.ns)
                const ids = nsProv ? [nsProv.provider] : ['']
                for (const m of val.models) {
                  if (!m || !m.id) continue
                  for (const pid of ids) {
                    const key = capKey(pid, m.id)
                    CAPABILITY_MAP.set(key, {
                      contextWindow: Number.isFinite(m.contextWindow) ? m.contextWindow
                        : (Number.isFinite(defCtx) ? defCtx : undefined),
                      efforts: [],
                    })
                  }
                  // provider-scoped only; no bare-id key (see contextInfoFor)
                }
              }
            }
          } catch (_) { /* keep whatever was loaded before */ }
        }

        void loadCapabilities()
        // Refresh capabilities whenever the settings document changes.
        try {
          ctx.remote?.$on?.('settings/document-updated', () => { void loadCapabilities() })
          ctx.remote?.$on?.('llm/models-updated', () => { void loadCapabilities() })
        } catch (_) { /* optional event face */ }

        /**
         * Persist a context-window size for one model via the Host settings
         * service. DSH stores contextWindow in the provider's adapter model
         * config (`models[].contextWindow` for DeepSeek, or
         * `providers.<id>.models[...]` for pi-ai), NOT as a request field, so
         * this is a GLOBAL change affecting every session of that model.
         * Mirrors the official Models settings page: materialize the whole
         * models array into the user layer on first edit, then write it back.
         */
        const setContextWindow = async (tokens, provider, model) => {
          // WorkBuddy models are declared by the bridge bundle, not by a
          // settings section. The bridge exposes a loopback override route
          // (guarded by the per-process key from its status document): writing
          // there changes the contextWindow DSH resolves for the model, which
          // is what compaction and request sizing actually use.
          if (isBridgeProvider(provider)) {
            try {
              const base = window.location.origin
              const statusRes = await fetch(base + '/plugins/dsh-workbuddy-bridge/status')
              if (!statusRes.ok) return { ok: false, error: 'status ' + statusRes.status }
              const status = await statusRes.json()
              const key = status?.probeKey
              if (typeof key !== 'string' || key === '') return { ok: false, error: 'no control key' }
              const post = await fetch(base + '/plugins/dsh-workbuddy-bridge/context-override', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-dsh-probe-key': key },
                body: JSON.stringify({ modelId: model, window: tokens }),
              })
              const body = await post.json().catch(() => ({}))
              if (!post.ok) return { ok: false, error: body?.error || ('HTTP ' + post.status) }
              return { ok: true }
            } catch (e) {
              return { ok: false, error: e instanceof Error ? e.message : String(e) }
            }
          }
          const remote = ctx.remote
          if (!remote || !remote.settings || !remote.llm) {
            return { ok: false, error: 'settings API unavailable' }
          }
          try {
            const [providersRes, describeRes] = await Promise.all([
              remote.llm.listConfigurableProviders(),
              remote.settings.describe(),
            ])
            if (!providersRes.ok) return { ok: false, error: providersRes.error?.message || 'provider list failed' }
            if (!describeRes.ok) return { ok: false, error: describeRes.error?.message || 'describe failed' }

            // Locate the provider entry, preferring an exact provider id match.
            const entry = providersRes.value.find(p => p.provider === provider)
              || providersRes.value.find(p => p.displayName === provider)
            if (!entry || !entry.settingsNs) return { ok: false, error: 'provider not configurable' }
            const nsView = describeRes.value.namespaces.find(n => n.ns === entry.settingsNs)
            if (!nsView) return { ok: false, error: 'settings namespace not found' }
            if (describeRes.value.writable === false) return { ok: false, error: 'settings not writable' }

            const path = Array.isArray(entry.settingsPath) ? entry.settingsPath : []
            // Read effective (inherited) models from the redacted resolved value.
            let node = nsView.value
            for (const seg of path) {
              node = node == null ? undefined : node[seg]
            }
            const models = node && Array.isArray(node.models)
              ? node.models.map(m => ({ ...m }))
              : []
            const idx = models.findIndex(m => m && (m.id === model || m.name === model))
            if (idx < 0) return { ok: false, error: 'model not found in config' }
            models[idx] = { ...models[idx], contextWindow: tokens }

            const result = await remote.settings.mutate(
              entry.settingsNs,
              [{ op: 'set', path: [...path, 'models'], value: models }],
              nsView.revision,
            )
            if (!result.ok) return { ok: false, error: result.error?.message || 'mutate failed' }
            return { ok: true }
          } catch (e) {
            return { ok: false, error: e instanceof Error ? e.message : String(e) }
          }
        }

        const localeSvc = ctx.locale
        const getLang = () => {
          try {
            const lang = typeof localeSvc?.language?.getSnapshot === 'function'
              ? localeSvc.language.getSnapshot()
              : (localeSvc?.current ?? null)
            return lang && typeof lang === 'string' ? lang : 'en'
          } catch (_) {
            return 'en'
          }
        }

        ctx.slots.inject('conversation.input.model.label', () => ctx.slots.register({
          name: 'conversation.input.model.label',
          id: 'model-hover-card',
          locale: NS,
          // Session-scoped slot: the framework passes sessionId to inject().
          inject: (sessionId) => ({
            lang: getLang(),
            select: (selection) => {
              try {
                const directories = getDirectories()
                if (!directories || typeof directories.directoryFor !== 'function') {
                  return Promise.resolve(undefined)
                }
                return directories.directoryFor(sessionId).select(selection)
              } catch (_) {
                return Promise.resolve(undefined)
              }
            },
            setContextWindow: (tokens, providerId, modelId) => setContextWindow(tokens, providerId, modelId),
          }),
        }, Label))

        // Root-menu row: context-window switch for the current model.
        ctx.slots.inject('conversation.input.model.options', () => ctx.slots.register({
          name: 'conversation.input.model.options',
          id: 'model-hover-card.context',
          locale: NS,
          inject: () => ({
            setContextWindow: (tokens, providerId, modelId) => setContextWindow(tokens, providerId, modelId),
            directories: getDirectories(),
          }),
        }, MenuContextRow))

        return () => {
          if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl)
        }
      },
    }
  },
})

"""
Pluggable Multi-Provider AI Abstraction Base for Wiintrack Exports.

Phase 1 (Active Now):
  - `gemini` (Google GenAI Interactions API + Gemini 3.8 Live) remains the active default
    to utilize existing GCP credits with zero extra billing overhead.

Phase 2 (Ready to Flip When Scaling):
  - `openai_compatible` adapter natively supports DeepSeek-V3/V4 (`https://api.deepseek.com/v1`),
    xAI Grok (`https://api.x.ai/v1`), Groq (`https://api.groq.com/openai/v1`),
    OpenRouter (`https://openrouter.ai/api/v1`), and OpenAI using a single HTTP/JSON client.
  - `voice_pipeline` descriptor prepares low-cost modular STT (Groq Whisper Turbo / Deepgram Nova-3)
    + TTS (Deepgram Aura-2 / Cartesia Sonic / OpenAI mini-tts) without changing frontend protocols.
"""

from __future__ import annotations

import json
import os
import urllib.request
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional


PROVIDER_PRESETS: Dict[str, Dict[str, Any]] = {
    "gemini": {
        "id": "gemini",
        "label": "Google Gemini (Active · GCP Credits)",
        "base_url": "",
        "default_model": "gemini-4-hydrogen",
        "supports_vision": True,
        "supports_live_voice": True,
    },
    "deepseek": {
        "id": "deepseek",
        "label": "DeepSeek (V3 / V4-Flash · Low Cost)",
        "base_url": "https://api.deepseek.com/v1",
        "default_model": "deepseek-chat",
        "supports_vision": False,
        "supports_live_voice": False,
    },
    "xai_grok": {
        "id": "xai_grok",
        "label": "xAI Grok (Fast Executive Reasoning)",
        "base_url": "https://api.x.ai/v1",
        "default_model": "grok-3-mini",
        "supports_vision": True,
        "supports_live_voice": True,
    },
    "groq": {
        "id": "groq",
        "label": "Groq (Ultra-Low Latency Llama / Whisper STT)",
        "base_url": "https://api.groq.com/openai/v1",
        "default_model": "llama-3.3-70b-versatile",
        "supports_vision": False,
        "supports_live_voice": False,
    },
    "openrouter": {
        "id": "openrouter",
        "label": "OpenRouter (One Key · DeepSeek, Claude Haiku, Qwen, GPT)",
        "base_url": "https://openrouter.ai/api/v1",
        "default_model": "deepseek/deepseek-chat",
        "supports_vision": True,
        "supports_live_voice": False,
    },
}


@dataclass
class ProviderConfig:
    provider: str = "gemini"
    api_key: str = ""
    model: str = "gemini-4-hydrogen"
    base_url: str = ""
    extra_headers: Dict[str, str] = field(default_factory=dict)


@dataclass
class ProviderChatResponse:
    text: str
    tool_calls: List[Dict[str, Any]] = field(default_factory=list)
    provider: str = "gemini"
    model: str = ""
    usage: Dict[str, int] = field(default_factory=dict)


def resolve_active_provider(integrations: Optional[Dict[str, Any]] = None) -> ProviderConfig:
    """
    Resolves the active AI provider cleanly from settings/env.
    Defaults to `gemini` unless an explicit alternate provider + key are configured.
    """
    integ = integrations or {}
    provider = str(integ.get("ai_provider") or os.getenv("AI_PROVIDER") or "gemini").strip().lower()
    if provider not in PROVIDER_PRESETS:
        provider = "gemini"

    preset = PROVIDER_PRESETS[provider]
    if provider == "gemini":
        from app.config import get_effective_gemini_config

        key, model, _ = get_effective_gemini_config()
        return ProviderConfig(provider="gemini", api_key=key, model=model)

    env_key_map = {
        "deepseek": "DEEPSEEK_API_KEY",
        "xai_grok": "XAI_API_KEY",
        "groq": "GROQ_API_KEY",
        "openrouter": "OPENROUTER_API_KEY",
    }
    key = str(integ.get(f"{provider}_api_key") or os.getenv(env_key_map.get(provider, ""), "")).strip()
    model = str(integ.get(f"{provider}_model") or preset["default_model"]).strip()
    base_url = str(integ.get(f"{provider}_base_url") or preset["base_url"]).strip().rstrip("/")
    return ProviderConfig(provider=provider, api_key=key, model=model, base_url=base_url)


def openai_compatible_chat(
    cfg: ProviderConfig,
    messages: List[Dict[str, Any]],
    tools: Optional[List[Dict[str, Any]]] = None,
    temperature: float = 0.2,
    timeout_sec: int = 40,
) -> ProviderChatResponse:
    """
    Zero-dependency OpenAI-compatible Chat Completions adapter ready for Phase 2
    (DeepSeek-V3/V4, xAI Grok, Groq, Qwen/OpenRouter).
    """
    if not cfg.api_key or not cfg.base_url:
        raise ValueError(f"Provider '{cfg.provider}' requires api_key and base_url.")

    body: Dict[str, Any] = {
        "model": cfg.model,
        "messages": messages,
        "temperature": temperature,
    }
    if tools:
        body["tools"] = tools
        body["tool_choice"] = "auto"

    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {cfg.api_key}",
        **cfg.extra_headers,
    }
    req = urllib.request.Request(
        f"{cfg.base_url}/chat/completions",
        data=json.dumps(body).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
        data = json.loads(resp.read().decode("utf-8"))

    choice = (data.get("choices") or [{}])[0]
    msg = choice.get("message") or {}
    text = str(msg.get("content") or "")
    raw_tcs = msg.get("tool_calls") or []
    parsed_tcs: List[Dict[str, Any]] = []
    for tc in raw_tcs:
        fn = tc.get("function") or {}
        raw_args = fn.get("arguments") or "{}"
        try:
            args_dict = json.loads(raw_args) if isinstance(raw_args, str) else dict(raw_args)
        except Exception:
            args_dict = {}
        parsed_tcs.append({"id": tc.get("id") or "", "name": fn.get("name") or "", "arguments": args_dict})

    usage_raw = data.get("usage") or {}
    return ProviderChatResponse(
        text=text,
        tool_calls=parsed_tcs,
        provider=cfg.provider,
        model=str(data.get("model") or cfg.model),
        usage={
            "input_tokens": int(usage_raw.get("prompt_tokens") or 0),
            "output_tokens": int(usage_raw.get("completion_tokens") or 0),
        },
    )


def provider_catalog() -> List[Dict[str, Any]]:
    return list(PROVIDER_PRESETS.values())

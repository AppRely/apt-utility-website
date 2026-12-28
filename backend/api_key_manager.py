"""Runtime-safe Anthropic API key storage for the agent service."""
import os
import tempfile
from pathlib import Path

from anthropic import Anthropic

ENV_NAME = "ANTHROPIC_API_KEY"
ENV_PATH = Path(os.getenv("AGENT_ENV_FILE", Path(__file__).resolve().parent / ".env"))

def mask_key(value: str) -> str:
    return f"{value[:7]}••••{value[-4:]}" if len(value) >= 12 else "••••"

def get_key() -> str | None:
    value = os.getenv(ENV_NAME)
    return value.strip() if value and value.strip() else None

def validate_key(value: str) -> None:
    if not value.startswith("sk-ant-"):
        raise ValueError("Invalid Anthropic API key format.")
    # A harmless authenticated request validates the key without sending user data.
    Anthropic(api_key=value).models.list(limit=1)

def _read_env() -> list[str]:
    try: return ENV_PATH.read_text().splitlines(keepends=True)
    except FileNotFoundError: return []

def save_key(value: str) -> str:
    lines, replaced = [], False
    for line in _read_env():
        if line.startswith(f"{ENV_NAME}="):
            lines.append(f"{ENV_NAME}={value}\n"); replaced = True
        else: lines.append(line)
    if not replaced: lines.append(f"{ENV_NAME}={value}\n")
    ENV_PATH.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(dir=ENV_PATH.parent, prefix=".env.")
    try:
        with os.fdopen(fd, "w") as stream: stream.writelines(lines)
        os.chmod(temporary, 0o600); os.replace(temporary, ENV_PATH)
    finally:
        if os.path.exists(temporary): os.unlink(temporary)
    os.environ[ENV_NAME] = value
    return mask_key(value)

def remove_key() -> None:
    lines = [line for line in _read_env() if not line.startswith(f"{ENV_NAME}=")]
    if ENV_PATH.exists(): ENV_PATH.write_text("".join(lines)); os.chmod(ENV_PATH, 0o600)
    os.environ.pop(ENV_NAME, None)

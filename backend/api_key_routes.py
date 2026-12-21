"""FastAPI router; include this router from the existing agent application."""
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, SecretStr
from .api_key_manager import get_key, mask_key, remove_key, save_key, validate_key

router = APIRouter(prefix="/agent", tags=["AI settings"])

class ApiKeyRequest(BaseModel):
    api_key: SecretStr

@router.get("/api-key/status")
def api_key_status():
    key = get_key()
    return {"configured": bool(key), "provider": "anthropic", **({"masked_key": mask_key(key)} if key else {})}

@router.post("/api-key")
def configure_api_key(request: ApiKeyRequest):
    value = request.api_key.get_secret_value().strip()
    try: validate_key(value)
    except Exception as error: raise HTTPException(status_code=400, detail="Anthropic API key validation failed.") from error
    return {"success": True, "provider": "anthropic", "masked_key": save_key(value)}

@router.delete("/api-key")
def delete_api_key():
    remove_key()
    return {"success": True}

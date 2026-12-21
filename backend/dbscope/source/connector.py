"""
Application source-code connector for DBScope.
Supports safe ZIP archive extraction and public GitHub repository ingestion.
Enforces read-only static analysis and prevents path traversal (Zip Slip).
"""

import io
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional
import urllib.request
import urllib.error

# Module-level tracking of active source workspace
_ACTIVE_SOURCE_DIR: Optional[Path] = None
_STATE_LOCK = threading.Lock()
_STATE_FILE = Path(tempfile.gettempdir()) / "dbscope_active_state.json"

# Max allowable uncompressed ZIP size (50MB) to mitigate decompression bombs
MAX_UNCOMPRESSED_SIZE_BYTES = 50 * 1024 * 1024

# Folders to ignore during repository source scanning
IGNORED_DIRECTORIES = {
    ".git",
    "node_modules",
    "__pycache__",
    ".venv",
    "venv",
    "env",
    ".tox",
    "dist",
    "build",
    ".eggs",
    ".pytest_cache",
    ".mypy_cache",
    "site-packages",
}


def get_default_source_dir() -> Path:
    """Return default sample_app source directory."""
    return Path(__file__).resolve().parent.parent / "sample_app"


def _write_state_file(state: Dict[str, Any]) -> None:
    """Atomically persist active source metadata to disk; raises RuntimeError on failure."""
    tmp_path: Optional[Path] = None
    try:
        _STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=str(_STATE_FILE.parent),
            prefix="dbscope_state_",
            suffix=".tmp",
            delete=False,
        ) as tmp_file:
            json.dump(state, tmp_file, indent=2)
            tmp_path = Path(tmp_file.name)
        os.replace(tmp_path, _STATE_FILE)
    except OSError as exc:
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass
        raise RuntimeError(f"Failed to persist active source metadata: {exc}") from exc


def _read_state_file() -> Optional[Dict[str, Any]]:
    """Read persisted active source metadata from disk; raises RuntimeError on corrupt/unreadable state."""
    if not _STATE_FILE.exists():
        return None
    try:
        data = json.loads(_STATE_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"Failed to read persisted active source state ({_STATE_FILE}): {exc}") from exc
    if not isinstance(data, dict):
        raise RuntimeError(
            f"Corrupt persisted active source state ({_STATE_FILE}): expected JSON object."
        )
    return data


def _default_source_info() -> Dict[str, Any]:
    """Return honest metadata for the built-in sample_app directory."""
    default_dir = get_default_source_dir().resolve()
    return {
        "active": True,
        "status": "active",
        "source_type": "sample",
        "type": "sample",
        "name": "Built-in Sample App (sample_app)",
        "url": None,
        "path": str(default_dir),
        "files_count": len(collect_python_files(default_dir)),
    }


def _missing_source_info(
    path_str: str,
    source_type: str = "custom",
    name: Optional[str] = None,
    url: Optional[str] = None,
) -> Dict[str, Any]:
    """Return explicit metadata when an active or persisted repository path is missing."""
    return {
        "active": False,
        "status": "missing",
        "source_type": source_type,
        "type": source_type,
        "name": name or Path(path_str).name or "Missing Repository",
        "url": url,
        "path": path_str,
        "files_count": 0,
        "message": f"Active source directory does not exist or is inaccessible: {path_str}",
    }


def get_active_source_info() -> Dict[str, Any]:
    """
    Return metadata about the currently active application source.
    Reports missing/deleted directories explicitly instead of silently masking errors.
    """
    default_dir = get_default_source_dir().resolve()

    with _STATE_LOCK:
        active_dir = _ACTIVE_SOURCE_DIR

        # Keep pytest runs isolated from stale persisted state files unless explicitly set
        if active_dir is None and "PYTEST_CURRENT_TEST" in os.environ:
            return _default_source_info()

        try:
            saved = _read_state_file()
        except RuntimeError as exc:
            if active_dir is None:
                return {
                    "active": False,
                    "status": "error",
                    "source_type": "unknown",
                    "type": "unknown",
                    "name": "Corrupt State File",
                    "url": None,
                    "path": str(_STATE_FILE),
                    "files_count": 0,
                    "message": str(exc),
                }
            saved = None

        if active_dir is not None:
            resolved_active = active_dir.resolve()
            if not resolved_active.exists() or not resolved_active.is_dir():
                src_type = saved.get("source_type", "custom") if saved and saved.get("path") == str(resolved_active) else "custom"
                src_name = saved.get("name") if saved and saved.get("path") == str(resolved_active) else resolved_active.name
                src_url = saved.get("url") if saved and saved.get("path") == str(resolved_active) else None
                return _missing_source_info(str(resolved_active), src_type, src_name, src_url)

            if resolved_active == default_dir:
                return _default_source_info()

            if saved and saved.get("path") == str(resolved_active):
                info = dict(saved)
                info["active"] = True
                info["status"] = "active"
                info["type"] = info.get("source_type", "custom")
                info["files_count"] = len(collect_python_files(resolved_active))
                return info

            return {
                "active": True,
                "status": "active",
                "source_type": "custom",
                "type": "custom",
                "name": resolved_active.name,
                "url": None,
                "path": str(resolved_active),
                "files_count": len(collect_python_files(resolved_active)),
            }

        if saved:
            saved_path_str = saved.get("path")
            src_type = saved.get("source_type", "custom")
            if src_type == "none":
                return {
                    "active": False,
                    "status": "none",
                    "source_type": "none",
                    "type": "none",
                    "name": None,
                    "url": None,
                    "path": None,
                    "files_count": 0,
                    "updated_at": saved.get("updated_at"),
                }
            if src_type == "sample":
                return _default_source_info()
            if saved_path_str:
                saved_path = Path(saved_path_str)
                if not saved_path.exists() or not saved_path.is_dir():
                    return _missing_source_info(
                        saved_path_str,
                        source_type=src_type,
                        name=saved.get("name"),
                        url=saved.get("url"),
                    )
                resolved_saved = saved_path.resolve()
                info = dict(saved)
                info["active"] = True
                info["status"] = "active"
                info["path"] = str(resolved_saved)
                info["type"] = src_type
                info["files_count"] = len(collect_python_files(resolved_saved))
                return info

        return _default_source_info()


def get_active_source_dir() -> Path:
    """
    Return current active source directory, honoring persisted state or sample_app.
    Raises RuntimeError if a previously selected custom repository directory is missing.
    """
    global _ACTIVE_SOURCE_DIR
    default_dir = get_default_source_dir().resolve()
    with _STATE_LOCK:
        if _ACTIVE_SOURCE_DIR is not None:
            resolved = Path(_ACTIVE_SOURCE_DIR).resolve()
            if resolved.exists() and resolved.is_dir():
                return resolved
            if resolved != default_dir:
                raise RuntimeError(
                    f"Active custom source directory does not exist or is inaccessible: {resolved}. "
                    "Re-upload the repository or reset to the built-in sample_app."
                )
            return get_default_source_dir()

        if "PYTEST_CURRENT_TEST" in os.environ:
            return get_default_source_dir()

        saved = _read_state_file()
        if saved:
            src_type = saved.get("source_type", "custom")
            if src_type == "none":
                raise RuntimeError(
                    "No source repository is currently active. "
                    "Upload a repository or reset to the built-in sample_app."
                )
            if src_type == "sample":
                return get_default_source_dir()
            if saved.get("path"):
                saved_path = Path(saved["path"])
                if not saved_path.exists() or not saved_path.is_dir():
                    raise RuntimeError(
                        f"Persisted custom source directory does not exist or is inaccessible: {saved['path']}. "
                        "Re-upload the repository or reset to the built-in sample_app."
                    )
                resolved_saved = saved_path.resolve()
                _ACTIVE_SOURCE_DIR = resolved_saved
                return resolved_saved

    return get_default_source_dir()


def set_active_source(
    path: Optional[Any] = None,
    source_type: str = "custom",
    name: str = "Active Repository",
    url: Optional[str] = None,
    files_count: Optional[int] = None,
    local_path: Optional[Any] = None,
) -> Dict[str, Any]:
    """
    Validate, activate, and persist source repository metadata.
    Raises ValueError for invalid/missing paths and RuntimeError if persistence fails.
    """
    global _ACTIVE_SOURCE_DIR
    target_val = path if path is not None else local_path
    if target_val is None:
        return reset_active_source(to_sample=True)

    target = Path(target_val).resolve()
    if not target.exists() or not target.is_dir():
        raise ValueError(f"Source directory does not exist or is not a directory: {target}")

    count = files_count if files_count is not None else len(collect_python_files(target))
    state: Dict[str, Any] = {
        "active": True,
        "status": "active",
        "source_type": source_type,
        "type": source_type,
        "name": name,
        "url": url,
        "path": str(target),
        "files_count": count,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }

    with _STATE_LOCK:
        _write_state_file(state)
        _ACTIVE_SOURCE_DIR = target

    return state


def reset_active_source(to_sample: bool = True) -> Dict[str, Any]:
    """
    Reset active source workspace and persist the reset state.
    Raises RuntimeError if persistence fails.
    """
    global _ACTIVE_SOURCE_DIR
    default_dir = get_default_source_dir().resolve()
    state: Dict[str, Any] = {
        "active": to_sample,
        "status": "active" if to_sample else "none",
        "source_type": "sample" if to_sample else "none",
        "type": "sample" if to_sample else "none",
        "name": "Built-in Sample App (sample_app)" if to_sample else None,
        "url": None,
        "path": str(default_dir) if to_sample else None,
        "files_count": len(collect_python_files(default_dir)) if to_sample else 0,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }

    with _STATE_LOCK:
        _write_state_file(state)
        _ACTIVE_SOURCE_DIR = default_dir if to_sample else None

    return state


def set_active_source_dir(path: Optional[Path]) -> None:
    """Set the active source directory for dependency scanning (backward-compatible wrapper)."""
    if path is None:
        reset_active_source(to_sample=True)
    else:
        target = Path(path)
        set_active_source(path=target, source_type="custom", name=target.name)


def cleanup_source_dir(path: Optional[Path] = None) -> None:
    """Safely remove a non-active temporary source directory."""
    if path is None:
        return
    default_dir = get_default_source_dir().resolve()
    resolved_target = Path(path).resolve()
    protected_paths: List[Path] = [default_dir]
    with _STATE_LOCK:
        if _ACTIVE_SOURCE_DIR is not None:
            protected_paths.append(Path(_ACTIVE_SOURCE_DIR).resolve())
        try:
            saved = _read_state_file()
        except RuntimeError:
            return
        if saved and saved.get("path"):
            protected_paths.append(Path(saved["path"]).resolve())

    for protected in protected_paths:
        if (
            resolved_target == protected
            or resolved_target in protected.parents
            or protected in resolved_target.parents
        ):
            return

    if resolved_target.exists():
        try:
            shutil.rmtree(resolved_target, ignore_errors=True)
        except Exception:
            pass


def validate_and_extract_zip(zip_bytes: bytes, target_dir: Path) -> List[Path]:
    """
    Safely extract a ZIP archive into target_dir with strict path traversal protection.

    Safety:
    - Verifies all paths stay inside target_dir (anti Zip-Slip).
    - Blocks path traversal (../, Windows drives, root paths).
    - Rejects symlink members.
    - Enforces max total extracted size limit.
    - Never executes extracted files.
    """
    if not zip_bytes:
        raise ValueError("Uploaded ZIP archive is empty.")

    target_dir.mkdir(parents=True, exist_ok=True)
    resolved_target = target_dir.resolve()

    try:
        archive = zipfile.ZipFile(io.BytesIO(zip_bytes))
    except zipfile.BadZipFile:
        raise ValueError("Invalid ZIP archive format.")

    total_uncompressed_size = 0
    extracted_files: List[Path] = []

    with archive:
        for member in archive.infolist():
            # Check uncompressed size limit
            total_uncompressed_size += member.file_size
            if total_uncompressed_size > MAX_UNCOMPRESSED_SIZE_BYTES:
                raise ValueError(
                    f"ZIP archive exceeds maximum allowable uncompressed size of {MAX_UNCOMPRESSED_SIZE_BYTES // (1024 * 1024)} MB."
                )

            # Prevent symlinks
            # Mode check: S_IFLNK is 0o120000
            if (member.external_attr >> 16) & 0o170000 == 0o120000:
                raise ValueError(f"Unsafe ZIP archive: symbolic link detected in member '{member.filename}'.")

            # Path traversal verification
            member_path = member.filename
            if member_path.startswith("/") or member_path.startswith("\\") or ":" in member_path:
                raise ValueError(f"Unsafe ZIP archive: absolute or drive path detected in '{member_path}'.")

            dest_path = (target_dir / member_path).resolve()
            try:
                dest_path.relative_to(resolved_target)
            except ValueError:
                raise ValueError(f"Security error: path traversal detected in ZIP member '{member_path}'.")

            # Ignore directories during individual extraction
            if member.is_dir():
                dest_path.mkdir(parents=True, exist_ok=True)
                continue

            dest_path.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(member) as source_file, open(dest_path, "wb") as dest_file:
                shutil.copyfileobj(source_file, dest_file)

            if dest_path.suffix.lower() == ".py":
                extracted_files.append(dest_path)

    return extracted_files


def parse_github_url(url: str) -> Dict[str, str]:
    """
    Validate and parse a GitHub repository URL into owner and repository name.
    """
    if not url or not isinstance(url, str):
        raise ValueError("GitHub repository URL cannot be empty.")

    cleaned = url.strip()
    match = re.match(
        r"^https?:\/\/github\.com\/([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+?)(?:\.git)?(?:\/)?$",
        cleaned,
        re.IGNORECASE,
    )
    if not match:
        raise ValueError(
            "Invalid GitHub URL format. Please provide a standard GitHub URL, e.g. https://github.com/owner/repo"
        )

    owner, repo = match.group(1), match.group(2)
    return {
        "owner": owner,
        "repo": repo,
        "clean_url": f"https://github.com/{owner}/{repo}",
    }


def fetch_github_repository(repo_url: str, target_dir: Path) -> Dict[str, Any]:
    """
    Safely clone or download a public GitHub repository into a temporary directory.

    Safety:
    - Only accesses public repositories without credentials.
    - If repository requires authentication, returns clear error stating authentication is required.
    - Never stores credentials.
    - Never executes code from repository.
    """
    parsed = parse_github_url(repo_url)
    owner = parsed["owner"]
    repo = parsed["repo"]
    clean_url = parsed["clean_url"]

    target_dir.mkdir(parents=True, exist_ok=True)

    # First attempt: git shallow clone (fastest if git is available)
    try:
        result = subprocess.run(
            ["git", "clone", "--depth", "1", "--single-branch", clean_url, str(target_dir)],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        if result.returncode == 0:
            return {
                "owner": owner,
                "repo": repo,
                "url": clean_url,
                "method": "git_clone",
            }
        else:
            stderr = result.stderr.lower()
            if "authentication failed" in stderr or "could not read username" in stderr or "terminal prompts disabled" in stderr:
                raise ValueError(
                    "Repository is private or requires authentication. DBScope only analyzes publicly accessible repositories without credentials."
                )
            if "repository not found" in stderr:
                raise ValueError(
                    f"GitHub repository '{owner}/{repo}' not found or is private (authentication required)."
                )
    except FileNotFoundError:
        # Git executable not on PATH; proceed to HTTP zip download
        pass
    except subprocess.TimeoutExpired:
        raise RuntimeError("GitHub repository clone timed out after 15 seconds.")

    # Fallback attempt: Download archive zipball for public repositories
    archive_urls = [
        f"https://github.com/{owner}/{repo}/archive/refs/heads/main.zip",
        f"https://github.com/{owner}/{repo}/archive/refs/heads/master.zip",
    ]

    zip_bytes: Optional[bytes] = None
    last_error: Optional[Exception] = None

    req_headers = {"User-Agent": "DBScope-Scanner/1.0"}

    for a_url in archive_urls:
        try:
            req = urllib.request.Request(a_url, headers=req_headers)
            with urllib.request.urlopen(req, timeout=12) as response:
                if response.status == 200:
                    zip_bytes = response.read()
                    break
        except urllib.error.HTTPError as e:
            last_error = e
            if e.code in (401, 403):
                raise ValueError(
                    "Repository is private or requires authentication. DBScope only analyzes publicly accessible repositories without credentials."
                )
            if e.code == 404:
                continue
        except Exception as e:
            last_error = e

    if zip_bytes is None:
        if isinstance(last_error, urllib.error.HTTPError) and last_error.code == 404:
            raise ValueError(
                f"GitHub repository '{owner}/{repo}' not found or is private (authentication required)."
            )
        raise RuntimeError(
            f"Failed to access GitHub repository '{owner}/{repo}': {last_error or 'Could not download repository archive'}"
        )

    # Extract downloaded zipball
    validate_and_extract_zip(zip_bytes, target_dir)
    return {
        "owner": owner,
        "repo": repo,
        "url": clean_url,
        "method": "archive_download",
    }


def collect_python_files(root_dir: Path) -> List[Path]:
    """
    Collect all Python source files (.py) under root_dir, skipping ignored folders and binary files.
    """
    python_files: List[Path] = []
    if not root_dir.exists():
        return python_files

    for dirpath, dirnames, filenames in os.walk(root_dir):
        # Prune ignored directories in-place
        dirnames[:] = [d for d in dirnames if d not in IGNORED_DIRECTORIES]

        for fname in filenames:
            if fname.lower().endswith(".py"):
                fpath = Path(dirpath) / fname
                try:
                    # Ignore files larger than 2MB
                    if fpath.stat().st_size <= 2 * 1024 * 1024:
                        python_files.append(fpath)
                except OSError:
                    pass

    return python_files

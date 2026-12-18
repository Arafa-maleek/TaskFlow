import hashlib
import hmac
import os
import re
import secrets
import sqlite3
import time
from contextlib import contextmanager
from datetime import date, datetime, time as dt_time, timezone
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = os.getenv("DB_PATH", str(BASE_DIR / "taskflow.db"))
SESSION_COOKIE_NAME = "tf_session"
SESSION_TTL_SECONDS = 7 * 24 * 60 * 60
COOKIE_SAMESITE = os.getenv("COOKIE_SAMESITE", "lax").strip().lower()
if COOKIE_SAMESITE not in ("lax", "strict", "none"):
    COOKIE_SAMESITE = "lax"


def get_connection():
    conn = sqlite3.connect(DB_PATH, timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


@contextmanager
def db_connection():
    conn = get_connection()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db():
    with db_connection() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                password_hash TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                expires_at INTEGER NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS lists (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                name TEXT NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                list_id INTEGER NOT NULL,
                user_id INTEGER NOT NULL,
                title TEXT NOT NULL,
                due_date TEXT,
                due_time TEXT,
                completed INTEGER NOT NULL DEFAULT 0,
                position INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                FOREIGN KEY (list_id) REFERENCES lists(id) ON DELETE CASCADE,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );
            """
        )


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    derived = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt.encode("utf-8"),
        n=16384,
        r=8,
        p=1,
        dklen=64,
    )
    return salt + ":" + derived.hex()


def verify_password(password: str, stored_hash: str) -> bool:
    parts = stored_hash.split(":")
    if len(parts) != 2:
        return False
    salt = parts[0]
    expected_hex = parts[1]
    derived = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt.encode("utf-8"),
        n=16384,
        r=8,
        p=1,
        dklen=64,
    )
    return hmac.compare_digest(derived.hex(), expected_hex)


MAX_PASSWORD_LENGTH = 128
MAX_FAILED_LOGINS = 5
LOCKOUT_SECONDS = 300
failed_logins = {}


def is_locked_out(username: str) -> bool:
    key = username.lower()
    now = time.time()
    recent = [t for t in failed_logins.get(key, []) if now - t < LOCKOUT_SECONDS]
    if recent:
        failed_logins[key] = recent
    else:
        failed_logins.pop(key, None)
    return len(recent) >= MAX_FAILED_LOGINS


def record_failed_login(username: str):
    failed_logins.setdefault(username.lower(), []).append(time.time())


DUMMY_HASH = hash_password("dummy-password")


def hash_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def create_session(user_id: int) -> str:
    raw_token = secrets.token_hex(32)
    token_hash = hash_token(raw_token)
    expires_at = int((time.time() + SESSION_TTL_SECONDS) * 1000)
    now = datetime.now(timezone.utc).isoformat()
    with db_connection() as conn:
        conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (int(time.time() * 1000),))
        conn.execute(
            "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
            (token_hash, user_id, expires_at, now),
        )
    return raw_token


def delete_session(raw_token: str):
    if not raw_token:
        return
    with db_connection() as conn:
        conn.execute("DELETE FROM sessions WHERE token_hash = ?", (hash_token(raw_token),))


def get_optional_user(request: Request):
    raw_token = request.cookies.get(SESSION_COOKIE_NAME)
    if not raw_token:
        return None
    token_digest = hash_token(raw_token)
    with db_connection() as conn:
        row = conn.execute(
            """
            SELECT users.id, users.username, sessions.expires_at
            FROM sessions
            JOIN users ON users.id = sessions.user_id
            WHERE sessions.token_hash = ?
            """,
            (token_digest,),
        ).fetchone()
        if row is None:
            return None
        if row["expires_at"] <= int(time.time() * 1000):
            conn.execute("DELETE FROM sessions WHERE token_hash = ?", (token_digest,))
            return None
    return {"id": row["id"], "username": row["username"]}


def get_current_user(request: Request):
    user = get_optional_user(request)
    if user is None:
        raise HTTPException(status_code=401, detail="Please log in to continue")
    return user


def is_https_request(request: Request) -> bool:
    proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    return request.url.scheme == "https" or proto == "https"


def set_session_cookie(request: Request, response: Response, raw_token: str):
    is_https = is_https_request(request)
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=raw_token,
        httponly=True,
        max_age=SESSION_TTL_SECONDS,
        path="/",
        secure=is_https or COOKIE_SAMESITE == "none",
        samesite=COOKIE_SAMESITE,
    )


def validate_due_date(raw: str | None) -> str | None:
    if raw is None:
        return None
    value = raw.strip()
    if not value:
        return None
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        raise HTTPException(status_code=400, detail="Due date must be YYYY-MM-DD")
    try:
        date.fromisoformat(value)
    except ValueError:
        raise HTTPException(status_code=400, detail="Due date is not a valid calendar date")
    return value


def validate_due_time(raw: str | None) -> str | None:
    if raw is None:
        return None
    value = raw.strip()
    if not value:
        return None
    if not re.fullmatch(r"\d{2}:\d{2}", value):
        raise HTTPException(status_code=400, detail="Due time must be HH:MM (24-hour format)")
    try:
        dt_time.fromisoformat(value)
    except ValueError:
        raise HTTPException(status_code=400, detail="Due time is not a valid time")
    return value


class AuthInput(BaseModel):
    username: str
    password: str


class ListInput(BaseModel):
    name: str


class ItemCreateInput(BaseModel):
    title: str
    due_date: str | None = None
    due_time: str | None = None


class ItemUpdateInput(BaseModel):
    title: str | None = None
    due_date: str | None = None
    due_time: str | None = None
    completed: bool | None = None


class ReorderInput(BaseModel):
    orderedIds: list[int]


def format_item(row):
    return {
        "id": row["id"],
        "list_id": row["list_id"],
        "title": row["title"],
        "due_date": row["due_date"],
        "due_time": row["due_time"],
        "completed": bool(row["completed"]),
        "position": row["position"],
        "created_at": row["created_at"],
    }


def user_owns_list(conn, list_id: int, user_id: int) -> bool:
    row = conn.execute(
        "SELECT id FROM lists WHERE id = ? AND user_id = ?",
        (list_id, user_id),
    ).fetchone()
    return row is not None


def fetch_lists_for_user(user_id: int):
    with db_connection() as conn:
        rows = conn.execute(
            """
            SELECT
                lists.id,
                lists.name,
                lists.created_at,
                COUNT(items.id) AS total_count,
                COALESCE(SUM(CASE WHEN items.completed = 0 THEN 1 ELSE 0 END), 0) AS open_count
            FROM lists
            LEFT JOIN items ON items.list_id = lists.id AND items.user_id = lists.user_id
            WHERE lists.user_id = ?
            GROUP BY lists.id
            ORDER BY lists.id ASC
            """,
            (user_id,),
        ).fetchall()
    return [dict(row) for row in rows]


init_db()
app = FastAPI(title="Task Flow")

default_origins = [
    "http://localhost:3000",
    "http://localhost:5173",
    "http://localhost:8000",
    "http://127.0.0.1:3000",
    "http://127.0.0.1:5173",
    "http://127.0.0.1:8000",
]
extra_origins = [
    origin.strip()
    for origin in os.getenv("ALLOWED_ORIGINS", "").split(",")
    if origin.strip()
]


# Registered before CORSMiddleware so CORS runs outermost and attaches headers to 403 responses.
@app.middleware("http")
async def verify_csrf(request: Request, call_next):
    if (
        request.method in ("POST", "PATCH", "PUT", "DELETE")
        and request.url.path.startswith("/api/")
        and request.cookies.get(SESSION_COOKIE_NAME)
        and request.headers.get("x-requested-with") != "fetch"
    ):
        return Response(
            content='{"detail":"Missing required request header"}',
            status_code=403,
            media_type="application/json",
        )
    return await call_next(request)


app.add_middleware(
    CORSMiddleware,
    allow_origins=default_origins + extra_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.post("/api/auth/signup", status_code=201)
def signup(payload: AuthInput, request: Request, response: Response):
    username = payload.username.strip()
    password = payload.password
    if not username:
        raise HTTPException(status_code=400, detail="Email or username is required")
    if not password:
        raise HTTPException(status_code=400, detail="Password is required")
    if len(password) < 6:
        raise HTTPException(status_code=400, detail="Password must be at least 6 characters long")
    if len(password) > MAX_PASSWORD_LENGTH:
        raise HTTPException(status_code=400, detail="Password must be at most 128 characters long")

    now = datetime.now(timezone.utc).isoformat()
    password_hash = hash_password(password)
    try:
        with db_connection() as conn:
            cursor = conn.execute(
                "INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)",
                (username, password_hash, now),
            )
            user_id = cursor.lastrowid
            conn.execute(
                "INSERT INTO lists (user_id, name, created_at) VALUES (?, ?, ?)",
                (user_id, "My Tasks", now),
            )
    except sqlite3.IntegrityError:
        raise HTTPException(
            status_code=409,
            detail="An account with this email or username already exists",
        )

    raw_token = create_session(user_id)
    set_session_cookie(request, response, raw_token)
    return {"user": {"id": user_id, "username": username}}


@app.post("/api/auth/login")
def login(payload: AuthInput, request: Request, response: Response):
    username = payload.username.strip()
    password = payload.password
    if not username or not password:
        raise HTTPException(status_code=400, detail="Email or username and password are required")
    if len(password) > MAX_PASSWORD_LENGTH:
        raise HTTPException(status_code=400, detail="Password must be at most 128 characters long")
    if is_locked_out(username):
        raise HTTPException(status_code=429, detail="Too many failed attempts. Try again in a few minutes")

    with db_connection() as conn:
        user = conn.execute(
            "SELECT id, username, password_hash FROM users WHERE username = ?",
            (username,),
        ).fetchone()

    stored_hash = user["password_hash"] if user is not None else DUMMY_HASH
    password_ok = verify_password(password, stored_hash)
    if user is None or not password_ok:
        record_failed_login(username)
        raise HTTPException(status_code=401, detail="Wrong email/username or password")

    failed_logins.pop(username.lower(), None)
    raw_token = create_session(user["id"])
    set_session_cookie(request, response, raw_token)
    return {"user": {"id": user["id"], "username": user["username"]}}


@app.post("/api/auth/logout")
def logout(request: Request, response: Response):
    delete_session(request.cookies.get(SESSION_COOKIE_NAME, ""))
    is_https = is_https_request(request)
    response.delete_cookie(
        key=SESSION_COOKIE_NAME,
        path="/",
        secure=is_https or COOKIE_SAMESITE == "none",
        samesite=COOKIE_SAMESITE,
    )
    return {"ok": True}


@app.get("/api/auth/me")
def me(request: Request):
    return {"user": get_optional_user(request)}


@app.get("/api/lists")
def get_lists(user=Depends(get_current_user)):
    return fetch_lists_for_user(user["id"])


@app.post("/api/lists", status_code=201)
def create_list(payload: ListInput, user=Depends(get_current_user)):
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="List name cannot be empty")
    now = datetime.now(timezone.utc).isoformat()
    with db_connection() as conn:
        cursor = conn.execute(
            "INSERT INTO lists (user_id, name, created_at) VALUES (?, ?, ?)",
            (user["id"], name, now),
        )
        list_id = cursor.lastrowid
    return {"id": list_id, "name": name, "created_at": now, "total_count": 0, "open_count": 0}


@app.patch("/api/lists/{list_id}")
def rename_list(list_id: int, payload: ListInput, user=Depends(get_current_user)):
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="List name cannot be empty")
    with db_connection() as conn:
        cursor = conn.execute(
            "UPDATE lists SET name = ? WHERE id = ? AND user_id = ?",
            (name, list_id, user["id"]),
        )
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="List not found")
        row = conn.execute(
            """
            SELECT
                lists.id,
                lists.name,
                lists.created_at,
                COUNT(items.id) AS total_count,
                COALESCE(SUM(CASE WHEN items.completed = 0 THEN 1 ELSE 0 END), 0) AS open_count
            FROM lists
            LEFT JOIN items ON items.list_id = lists.id AND items.user_id = lists.user_id
            WHERE lists.id = ? AND lists.user_id = ?
            GROUP BY lists.id
            """,
            (list_id, user["id"]),
        ).fetchone()
    return dict(row)


@app.delete("/api/lists/{list_id}")
def delete_list(list_id: int, user=Depends(get_current_user)):
    with db_connection() as conn:
        cursor = conn.execute(
            "DELETE FROM lists WHERE id = ? AND user_id = ?",
            (list_id, user["id"]),
        )
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="List not found")
    return {"deleted": True, "id": list_id}


@app.get("/api/lists/{list_id}/items")
def list_items(list_id: int, user=Depends(get_current_user)):
    with db_connection() as conn:
        if not user_owns_list(conn, list_id, user["id"]):
            raise HTTPException(status_code=404, detail="List not found")
        rows = conn.execute(
            """
            SELECT id, list_id, title, due_date, due_time, completed, position, created_at
            FROM items
            WHERE list_id = ? AND user_id = ?
            ORDER BY position ASC, id ASC
            """,
            (list_id, user["id"]),
        ).fetchall()
    return [format_item(row) for row in rows]


@app.post("/api/lists/{list_id}/items", status_code=201)
def add_item(list_id: int, payload: ItemCreateInput, user=Depends(get_current_user)):
    title = payload.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="Item text cannot be empty")
    due_date = validate_due_date(payload.due_date)
    due_time = validate_due_time(payload.due_time)
    if not due_date:
        due_time = None

    with db_connection() as conn:
        if not user_owns_list(conn, list_id, user["id"]):
            raise HTTPException(status_code=404, detail="List not found")
        max_row = conn.execute(
            "SELECT COALESCE(MAX(position), -1) AS max_pos FROM items WHERE list_id = ? AND user_id = ?",
            (list_id, user["id"]),
        ).fetchone()
        next_position = max_row["max_pos"] + 1
        now = datetime.now(timezone.utc).isoformat()
        cursor = conn.execute(
            """
            INSERT INTO items (list_id, user_id, title, due_date, due_time, completed, position, created_at)
            VALUES (?, ?, ?, ?, ?, 0, ?, ?)
            """,
            (list_id, user["id"], title, due_date, due_time, next_position, now),
        )
        item_id = cursor.lastrowid
        created = conn.execute(
            "SELECT id, list_id, title, due_date, due_time, completed, position, created_at FROM items WHERE id = ?",
            (item_id,),
        ).fetchone()
    return format_item(created)


@app.post("/api/lists/{list_id}/clear-completed")
def clear_completed(list_id: int, user=Depends(get_current_user)):
    with db_connection() as conn:
        if not user_owns_list(conn, list_id, user["id"]):
            raise HTTPException(status_code=404, detail="List not found")
        cursor = conn.execute(
            "DELETE FROM items WHERE list_id = ? AND user_id = ? AND completed = 1",
            (list_id, user["id"]),
        )
        cleared = cursor.rowcount
    return {"cleared": cleared}

@app.patch("/api/lists/{list_id}/reorder")
def reorder_items(list_id: int, payload: ReorderInput, user=Depends(get_current_user)):
    with db_connection() as conn:
        if not user_owns_list(conn, list_id, user["id"]):
            raise HTTPException(status_code=404, detail="List not found")
        position = 0
        for item_id in payload.orderedIds:
            conn.execute(
                "UPDATE items SET position = ? WHERE id = ? AND list_id = ? AND user_id = ?",
                (position, item_id, list_id, user["id"]),
            )
            position += 1
    return {"ok": True}

@app.patch("/api/items/{item_id}")
def update_item(item_id: int, payload: ItemUpdateInput, user=Depends(get_current_user)):
    with db_connection() as conn:
        existing = conn.execute(
            """
            SELECT id, list_id, title, due_date, due_time, completed, position, created_at
            FROM items
            WHERE id = ? AND user_id = ?
            """,
            (item_id, user["id"]),
        ).fetchone()
        if existing is None:
            raise HTTPException(status_code=404, detail="Item not found")

        title = payload.title.strip() if payload.title is not None else existing["title"]
        if not title:
            raise HTTPException(status_code=400, detail="Item text cannot be empty")
        due_date = existing["due_date"] if payload.due_date is None else validate_due_date(payload.due_date)
        due_time = existing["due_time"] if payload.due_time is None else validate_due_time(payload.due_time)
        if not due_date:
            due_time = None
        completed = int(payload.completed) if payload.completed is not None else existing["completed"]

        conn.execute(
            "UPDATE items SET title = ?, due_date = ?, due_time = ?, completed = ? WHERE id = ? AND user_id = ?",
            (title, due_date, due_time, completed, item_id, user["id"]),
        )
        updated = conn.execute(
            "SELECT id, list_id, title, due_date, due_time, completed, position, created_at FROM items WHERE id = ?",
            (item_id,),
        ).fetchone()
    return format_item(updated)


@app.delete("/api/items/{item_id}")
def delete_item(item_id: int, user=Depends(get_current_user)):
    with db_connection() as conn:
        cursor = conn.execute(
            "DELETE FROM items WHERE id = ? AND user_id = ?",
            (item_id, user["id"]),
        )
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Item not found")
    return {"deleted": True, "id": item_id}


PUBLIC_FILES = {
    "index.html",
    "app.js",
    "sw.js",
    "manifest.json",
    "icon-192.png",
    "icon-512.png",
    "icon-maskable-512.png",
}


@app.get("/")
def serve_root():
    return FileResponse(BASE_DIR / "index.html")


@app.get("/{filename}")
def serve_static(filename: str):
    if filename not in PUBLIC_FILES:
        raise HTTPException(status_code=404, detail="Not found")
    return FileResponse(BASE_DIR / filename)

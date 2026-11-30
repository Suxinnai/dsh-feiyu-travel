import argparse
from base64 import b64encode
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from hashlib import sha256
from http.client import HTTPException
from ipaddress import ip_address
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener


SHANGHAI = timezone(timedelta(hours=8))
TRIP_ID = re.compile(r"\d{4}-\d{2}-\d{2}", re.ASCII)
QQ_ACCOUNT = re.compile(r"[1-9]\d{4,11}", re.ASCII)
QQ_MESSAGE = re.compile(r"-?[1-9]\d{0,20}", re.ASCII)
PHOTO_LIMIT = 5 * 1024 * 1024
ALBUM_LIMIT = 18 * 1024 * 1024
PHOTO_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp"}
BLOCKED_TEXT = re.compile(
    r"[@＠]|\[\s*(?:CQ:|/?QQ\b|reply:)|https?\s*[:：]|www\.|"
    r"\b[a-z][a-z0-9+.-]*://|\d{5,}|(?<!\d)1[3-9](?:[ -]?\d){9}(?!\d)|"
    r"[\x00-\x09\x0b-\x1f\x7f]",
    re.IGNORECASE,
)


class ScopeError(ValueError):
    pass


@dataclass(frozen=True)
class Scope:
    endpoint: str
    token: str
    bindings: tuple
    bridge_endpoint: str = ""


def read_bytes(path, limit):
    if path.is_symlink():
        raise ValueError("symbolic link")
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
    with os.fdopen(fd, "rb") as handle:
        if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
            raise ValueError("expected a regular file")
        raw = handle.read(limit + 1)
    if len(raw) > limit:
        raise ValueError("file exceeds size limit")
    return raw


def read_json(path, limit=1024 * 1024):
    result = json.loads(read_bytes(path, limit))
    if not isinstance(result, dict):
        raise ValueError("expected a JSON object")
    return result


def qq_id(value):
    value = str(value)
    return value if QQ_ACCOUNT.fullmatch(value) else ""


def load_scope(home, state_dir, onebot_endpoint=None):
    pinned = read_json(state_dir / "recipients.json")
    bridge = read_json(home / "qq-bridge-config.json")
    comics = read_json(home / "feiyu-daily-comic.json")
    owner = qq_id(pinned.get("ownerId"))
    groups = pinned.get("groupIds")
    if not owner or owner != qq_id(bridge.get("主人QQ")) or not isinstance(groups, list):
        raise ScopeError("The pinned travel recipient configuration is invalid.")
    group_ids = [qq_id(group) for group in groups]
    comic_groups = comics.get("groupIds")
    if (len(group_ids) != 4 or len(set(group_ids)) != 4 or not all(group_ids)
            or not isinstance(comic_groups, list) or len(comic_groups) != 4
            or set(group_ids) != {qq_id(group) for group in comic_groups}):
        raise ScopeError("The four pinned group bindings no longer match the comic push groups.")
    if (not all(bridge.get(key) is True for key in ("总开关", "转私聊", "转群", "发图"))
            or bridge.get("试运行") is not False):
        raise ScopeError("The QQ bridge does not permit photo delivery to private and group chats.")
    rows = bridge.get("绑定")
    if not isinstance(rows, list):
        raise ScopeError("The QQ bridge is missing its binding list.")
    bindings = []
    for kind, target, row_type in [("private", owner, "私聊"), *[("group", g, "群") for g in group_ids]]:
        matching = [row.get("会话") for row in rows if isinstance(row, dict)
                    and row.get("开") is not False and row.get("类型") == row_type
                    and qq_id(row.get("号码")) == target]
        if len(matching) != 1 or not isinstance(matching[0], str) or not matching[0].strip():
            raise ScopeError("Each pinned travel recipient requires exactly one active QQ binding.")
        bindings.append((kind, target, matching[0]))
    address = bridge.get("NapCat")
    token = bridge.get("令牌")
    if not isinstance(address, str) or not isinstance(token, str) or not re.fullmatch(r"[!-~]+", token):
        raise ScopeError("The configured OneBot endpoint or authentication is missing.")
    url = urlsplit(address)
    if (url.scheme not in {"http", "https"} or not url.hostname or url.username is not None
            or url.password is not None or url.query or url.fragment):
        raise ScopeError("The configured OneBot URL is invalid.")
    endpoint = address.rstrip("/")
    if onebot_endpoint:
        local = urlsplit(onebot_endpoint)
        try:
            loopback = ip_address(local.hostname).is_loopback
        except ValueError:
            loopback = False
        if (not loopback or local.scheme != url.scheme or local.port != url.port
                or local.path.rstrip("/") != url.path.rstrip("/") or local.username is not None
                or local.password is not None or local.query or local.fragment):
            raise ScopeError("The OneBot override must be the matching loopback port mapping.")
        endpoint = onebot_endpoint.rstrip("/")
    return Scope(endpoint, token, tuple(bindings), address.rstrip("/"))


def plain_text(value, limit, *, multiline=False):
    if not isinstance(value, str) or len(value) > limit or not value.strip() or BLOCKED_TEXT.search(value):
        raise ValueError("invalid travel text")
    if "\n" in value and not multiline:
        raise ValueError("destination must be one line")
    return value.strip()


def load_photo(directory, stem, name):
    if not isinstance(name, str) or name not in {stem + ext for ext in PHOTO_EXTENSIONS}:
        raise ValueError("invalid travel photo name")
    path = directory / name
    try:
        photo = read_bytes(path, PHOTO_LIMIT)
    except OSError as error:
        raise ValueError("travel photo is unavailable") from error
    ext = path.suffix
    if ext == ".png":
        matches = photo.startswith(b"\x89PNG\r\n\x1a\n")
    elif ext == ".webp":
        matches = photo.startswith(b"RIFF") and photo[8:12] == b"WEBP"
    else:
        matches = photo.startswith(b"\xff\xd8\xff")
    if len(photo) < 12 or not matches:
        raise ValueError("travel photo format does not match its extension")
    return photo


def load_album(directory, trip_id, names):
    if not isinstance(names, list) or not 3 <= len(names) <= 5:
        raise ValueError("a travel album must contain three to five photos")
    photos = []
    hashes = set()
    total = 0
    for index, name in enumerate(names, start=1):
        stem = f"{trip_id}-{index}"
        if name != stem + ".png":
            raise ValueError("invalid travel album photo name or order")
        photo = load_photo(directory, stem, name)
        digest = sha256(photo).hexdigest()
        total += len(photo)
        if total > ALBUM_LIMIT or digest in hashes:
            raise ValueError("travel album is too large or has a repeated photo")
        photos.append(photo)
        hashes.add(digest)
    return photos


def load_trip(path, now):
    record = read_json(path, 8192)
    fields = {"tripId", "destination", "completedAt", "summary"}
    album = set(record) == fields | {"photos"}
    if not album and set(record) != fields | {"photo"}:
        raise ValueError("invalid travel record fields")
    trip_id = record["tripId"]
    if not isinstance(trip_id, str) or not TRIP_ID.fullmatch(trip_id) or path.stem != trip_id:
        raise ValueError("invalid travel trip id")
    started = date.fromisoformat(trip_id)
    raw_time = record["completedAt"]
    if not isinstance(raw_time, str) or len(raw_time) > 35 or "T" not in raw_time:
        raise ValueError("invalid completion time")
    completed = datetime.fromisoformat(raw_time)
    if completed.tzinfo is None or completed.astimezone(SHANGHAI).date() < started or completed > now:
        raise ValueError("trip completion is not valid")
    destination = plain_text(record["destination"], 60)
    summary = plain_text(record["summary"], 650 if album else 350, multiline=True)
    if album:
        passages = re.split(r"\n(?:[ \t]*\n)+", summary)
        if not 3 <= len(passages) <= 5 or not all(passage.strip() for passage in passages):
            raise ValueError("a travel album diary must contain three to five passages")
    photos = (load_album(path.parent, trip_id, record["photos"]) if album
              else [load_photo(path.parent, trip_id, record["photo"])])
    return trip_id, f"大肥鱼的云旅行 · {destination}\n\n{summary}\n\n（云旅行插画，游记根据公开资料创作）", photos


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def send_one(scope, kind, target, message):
    action = "send_private_msg" if kind == "private" else "send_group_msg"
    id_field = "user_id" if kind == "private" else "group_id"
    body = {id_field: int(target), "message": message}
    request = Request(f"{scope.endpoint}/{action}", json.dumps(body).encode(), method="POST", headers={
        "Authorization": f"Bearer {scope.token}",
        "Content-Type": "application/json",
    })
    try:
        with build_opener(ProxyHandler({}), NoRedirect()).open(request, timeout=30) as response:
            raw = response.read(65537)
        if len(raw) <= 65536:
            reply = json.loads(raw)
            result = reply.get("data") if isinstance(reply, dict) else None
            msg_id = str(result.get("message_id", "")) if isinstance(result, dict) else ""
            if isinstance(reply, dict) and reply.get("status") == "ok" and reply.get("retcode") == 0 and QQ_MESSAGE.fullmatch(msg_id):
                return {"status": "sent", "messageId": msg_id}
    except URLError as error:
        if isinstance(error.reason, ConnectionRefusedError):
            return {"status": "pending"}
    except (HTTPException, OSError, ValueError):
        pass
    return {"status": "unconfirmed"}


@contextmanager
def dispatch_lock(state_dir):
    with (state_dir / "dispatch.lock").open("a+b") as lock:
        if os.name == "nt":
            import msvcrt
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def save_receipt(path, receipt):
    fd, name = tempfile.mkstemp(dir=path.parent, prefix=".receipt-")
    temporary = Path(name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(receipt, handle)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
        if hasattr(os, "O_DIRECTORY"):
            parent_fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(parent_fd)
            finally:
                os.close(parent_fd)
    finally:
        temporary.unlink(missing_ok=True)


def targets_for(scope):
    return {f"{kind}:{target}": (kind, target) for kind, target, _session in scope.bindings}


def publish_delivery_counts(home, trip_id, deliveries):
    counts = {status: sum(value["status"] == status for value in deliveries.values())
              for status in ("sent", "pending", "sending", "unconfirmed")}
    status = {"tripId": trip_id, **counts, "total": len(deliveries)}
    directory = home / "feiyu-travel-push-status"
    try:
        if directory.is_symlink():
            raise ValueError("unexpected status directory")
        directory.mkdir(mode=0o700, exist_ok=True)
        path = directory / (trip_id + ".json")
        try:
            if read_json(path) == status:
                return
        except (FileNotFoundError, ValueError):
            pass
        save_receipt(path, status)
    except (OSError, ValueError):
        # Private delivery receipts remain authoritative if the panel mirror cannot be refreshed.
        print("Could not refresh travel delivery counts for the panel.", file=sys.stderr)


def dispatch_trip(home, state_dir, scope, path, trip_id, text, photos, send, onebot_endpoint):
    targets = targets_for(scope)
    digest = sha256(text.encode()).hexdigest()
    photo_digests = [sha256(photo).hexdigest() for photo in photos]
    expected_photos = {"photoSha256": photo_digests[0]} if len(photos) == 1 else {"photoSha256s": photo_digests}
    try:
        receipt = read_json(path)
    except FileNotFoundError:
        receipt = {"tripId": trip_id, "messageSha256": digest, **expected_photos,
                   "deliveries": {key: {"status": "pending"} for key in targets}}
        save_receipt(path, receipt)
    deliveries = receipt.get("deliveries")
    saved_photos = {key: receipt[key] for key in ("photoSha256", "photoSha256s") if key in receipt}
    if (receipt.get("tripId") != trip_id or receipt.get("messageSha256") != digest
            or saved_photos != expected_photos
            or not isinstance(deliveries, dict) or set(deliveries) != set(targets)
            or any(not isinstance(row, dict) or row.get("status") not in {"pending", "sending", "sent", "unconfirmed"}
                   for row in deliveries.values())):
        raise ValueError("travel delivery receipt no longer matches its trip or recipients")
    publish_delivery_counts(home, trip_id, deliveries)

    def checkpoint():
        save_receipt(path, receipt)
        publish_delivery_counts(home, trip_id, deliveries)

    changed = False
    message = None
    for key, (kind, target) in targets.items():
        status = deliveries[key]["status"]
        if status == "sending":
            deliveries[key] = {"status": "unconfirmed"}
            checkpoint()
            changed = True
        if status != "pending":
            continue
        if load_scope(home, state_dir, onebot_endpoint) != scope:
            raise ScopeError("The QQ bindings changed during travel delivery.")
        if message is None:
            message = [{"type": "text", "data": {"text": text}}]
            message.extend({"type": "image", "data": {"file": "base64://" + b64encode(photo).decode("ascii")}}
                           for photo in photos)
        deliveries[key] = {"status": "sending"}
        checkpoint()
        deliveries[key] = send(scope, kind, target, message)
        checkpoint()
        changed = True
    if changed:
        counts = {status: sum(row["status"] == status for row in deliveries.values())
                  for status in ("sent", "pending", "unconfirmed")}
        print(f"{trip_id} travel receipt: {counts['sent']} confirmed, "
              f"{counts['pending']} pending, {counts['unconfirmed']} unconfirmed.")


def run(home, state_dir, *, check=False, send=send_one, onebot_endpoint=None):
    scope = load_scope(home, state_dir, onebot_endpoint)
    if check:
        print("Travel delivery scope verified for one private chat and four groups.")
        return True
    outbox = home / "worlds" / "dafeiyu" / "room" / "旅行" / "推送队列"
    if not outbox.exists():
        return True
    if not outbox.is_dir() or any(directory.is_symlink() for directory in (outbox, outbox.parent)):
        raise ValueError("invalid travel outbox directory")
    ok = True
    with dispatch_lock(state_dir):
        receipts = state_dir / "receipts"
        receipts.mkdir(mode=0o700, exist_ok=True)
        for entry in sorted(outbox.glob("*.json")):
            try:
                trip_id, text, photos = load_trip(entry, datetime.now(timezone.utc))
                dispatch_trip(home, state_dir, scope, receipts / entry.name, trip_id, text, photos, send, onebot_endpoint)
            except ScopeError:
                raise
            except (ValueError, TypeError):
                print("Skipped a travel record with invalid data or a mismatched receipt.", file=sys.stderr)
                ok = False
    return ok


def main():
    parser = argparse.ArgumentParser(description="Deliver completed Dafeiyu travel journals to pinned QQ recipients.")
    parser.add_argument("--dsh-home", required=True, type=Path)
    parser.add_argument("--state-dir", required=True, type=Path)
    parser.add_argument("--onebot-endpoint", help="verified loopback mapping for the configured OneBot endpoint")
    parser.add_argument("--check", action="store_true", help="check scope without sending messages")
    args = parser.parse_args()
    try:
        return 0 if run(args.dsh_home, args.state_dir, check=args.check, onebot_endpoint=args.onebot_endpoint) else 1
    except ScopeError as error:
        print(error, file=sys.stderr)
    except (ValueError, OSError, TypeError) as error:
        print(f"Travel dispatcher could not complete this pass ({type(error).__name__}).", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())

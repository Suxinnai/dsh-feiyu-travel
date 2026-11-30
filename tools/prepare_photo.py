"""Put a completed trip's travel album into the outbox."""

import argparse
from datetime import date
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import sys
import tempfile


DSH_HOME = Path(os.environ.get('DSH_HOME') or Path.home() / '.dsh')
GENERATED = Path('/workspace/generated-images')
MAX_PHOTO = 5 * 1024 * 1024
MAX_ALBUM = 18 * 1024 * 1024
PNG = b'\x89PNG\r\n\x1a\n'


def photo_bytes(path):
    if path.is_symlink() or not path.is_file():
        raise ValueError('expected a regular PNG file')
    with path.open('rb') as photo:
        content = photo.read(MAX_PHOTO + 1)
    if not 12 <= len(content) <= MAX_PHOTO or not content.startswith(PNG):
        raise ValueError('expected a PNG within 5 MiB')
    return content


def publish_once(path, content):
    fd, name = tempfile.mkstemp(dir=path.parent, prefix='.travel-')
    scratch = Path(name)
    try:
        with os.fdopen(fd, 'wb') as temporary:
            temporary.write(content)
            temporary.flush()
            os.fsync(temporary.fileno())
        try:
            os.link(scratch, path)
        except FileExistsError:
            if path.is_symlink() or path.read_bytes() != content:
                raise ValueError('a different file has already been published') from None
        if hasattr(os, 'O_DIRECTORY'):
            directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
    finally:
        scratch.unlink(missing_ok=True)


def generated_photo(source, generated):
    source = Path(source)
    if source.is_symlink():
        raise ValueError('expected a regular PNG file')
    path = source.resolve(strict=True)
    if not path.is_relative_to(generated.resolve(strict=True)) or path.suffix.lower() != '.png':
        raise ValueError('use a PNG returned by image_edit under /workspace/generated-images')
    return photo_bytes(path)


def validate_album(images):
    if sum(map(len, images)) > MAX_ALBUM:
        raise ValueError('travel album exceeds 18 MiB')
    if len({sha256(image).digest() for image in images}) != len(images):
        raise ValueError('travel album contains duplicate photos')


def prepare_album(outbox, trip_id, pending, ready, sources, generated):
    passages = re.split(r'\n(?:[ \t]*\n)+', pending['summary'].strip())
    if not 3 <= len(passages) <= 5 or not all(passage.strip() for passage in passages):
        raise ValueError('travel album needs 3 to 5 diary passages separated by blank lines')
    if not isinstance(sources, list) or not 3 <= len(sources) <= 5:
        if ready.exists():
            raise ValueError('a different travel payload is already queued')
        return 'needs_photos'
    if not all(isinstance(source, str) and Path(source).is_absolute() for source in sources):
        raise ValueError('albumPhotoPaths must contain absolute generated PNG paths')
    photos = [outbox / f'{trip_id}-{index}.png' for index in range(1, len(sources) + 1)]
    content = json.dumps({**pending, 'photos': [path.name for path in photos]}, ensure_ascii=False).encode() + b'\n'
    if ready.exists() or ready.is_symlink():
        if ready.is_symlink() or ready.read_bytes() != content:
            raise ValueError('a different travel payload is already queued')
        validate_album([photo_bytes(path) for path in photos])
        return 'ready'

    images = [generated_photo(source, generated) for source in sources]
    validate_album(images)
    for path, image in zip(photos, images):
        if path.is_symlink() or (path.exists() and photo_bytes(path) != image):
            raise ValueError('a different photo has already been staged for this album')
    for path, image in zip(photos, images):
        publish_once(path, image)
    publish_once(ready, content)
    return 'ready'


def prepare(room, generated, source=None, *, album=False):
    state = json.loads((room / '状态.json').read_text(encoding='utf-8'))
    pending = state.get('pendingPush')
    fields = {'tripId', 'destination', 'completedAt', 'summary'}
    if state.get('traveling') is not False or not isinstance(pending, dict) or set(pending) != fields:
        raise ValueError('the trip must be completed with pendingPush saved')
    trip_id = pending['tripId']
    if (not isinstance(trip_id, str) or date.fromisoformat(trip_id).isoformat() != trip_id
            or trip_id != state.get('startedAt')):
        raise ValueError('invalid completed trip date')
    for field, limit in (('destination', 60), ('summary', 650 if album else 350), ('completedAt', 35)):
        value = pending[field]
        if not isinstance(value, str) or not value.strip() or len(value) > limit:
            raise ValueError(f'invalid pendingPush {field}')

    outbox = room / '推送队列'
    if outbox.is_symlink():
        raise ValueError('the travel outbox must be a directory')
    outbox.mkdir(exist_ok=True, mode=0o700)
    ready = outbox / (trip_id + '.json')
    if album:
        return prepare_album(outbox, trip_id, pending, ready, state.get('albumPhotoPaths'), generated)
    photo = outbox / (trip_id + '.png')
    content = json.dumps({**pending, 'photo': photo.name}, ensure_ascii=False).encode() + b'\n'
    if ready.exists() or ready.is_symlink():
        if ready.is_symlink() or ready.read_bytes() != content:
            raise ValueError('a different travel payload is already queued')
        photo_bytes(photo)
        return 'ready'
    if photo.exists() or photo.is_symlink():
        photo_bytes(photo)
    elif source is None:
        return 'needs_photo'
    else:
        publish_once(photo, generated_photo(source, generated))
    publish_once(ready, content)
    return 'ready'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--album', action='store_true', help='queue the selected albumPhotoPaths')
    parser.add_argument('--dsh-home', type=Path, default=DSH_HOME)
    parser.add_argument('--generated-root', type=Path, default=GENERATED)
    parser.add_argument('photo_path', nargs='?', type=Path)
    args = parser.parse_args()
    try:
        if args.album and args.photo_path:
            parser.error('--album reads the selected paths from the saved trip state')
        room = args.dsh_home / 'worlds' / 'dafeiyu' / 'room' / '旅行'
        print(prepare(room, args.generated_root, args.photo_path, album=args.album))
    except (OSError, ValueError, TypeError) as error:
        print(f'Travel image queue incomplete: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())

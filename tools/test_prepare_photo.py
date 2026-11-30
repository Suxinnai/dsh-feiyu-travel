import base64
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from prepare_photo import MAX_PHOTO, prepare


PHOTO = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aT1sAAAAASUVORK5CYII=')


class PreparePhotoTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.room = self.base / 'room'
        self.room.mkdir()
        self.generated = self.base / 'generated-images'
        self.generated.mkdir()
        self.source = self.generated / 'travel.png'
        self.source.write_bytes(PHOTO)
        self.pending = {'tripId': '2026-11-28', 'destination': '烟墩角',
                        'completedAt': '2026-11-30T18:45:00+08:00', 'summary': '天鹅在海草房前叫。'}
        self.state = self.room / '状态.json'
        self.state.write_text(json.dumps({'traveling': False, 'startedAt': '2026-11-28',
                                          'pendingPush': self.pending}), encoding='utf-8')
        outbox = self.room / '推送队列'
        self.photo = outbox / '2026-11-28.png'
        self.ready = outbox / '2026-11-28.json'

    def test_waits_for_photo_without_a_sendable_record(self):
        self.assertEqual(prepare(self.room, self.generated), 'needs_photo')
        self.assertFalse(self.ready.exists())

    def test_publishes_one_photo_and_diary_and_can_repeat_safely(self):
        self.assertEqual(prepare(self.room, self.generated, self.source), 'ready')
        self.assertEqual(self.photo.read_bytes(), PHOTO)
        self.assertEqual(json.loads(self.ready.read_bytes()), {**self.pending, 'photo': self.photo.name})
        self.source.unlink()
        before = self.ready.stat().st_mtime_ns
        self.assertEqual(prepare(self.room, self.generated), 'ready')
        self.assertEqual(self.ready.stat().st_mtime_ns, before)

    def test_recovers_when_interrupted_after_staging_the_photo(self):
        self.photo.parent.mkdir()
        self.photo.write_bytes(PHOTO)
        self.assertEqual(prepare(self.room, self.generated), 'ready')
        self.assertEqual(self.photo.read_bytes(), PHOTO)
        self.assertTrue(self.ready.is_file())

    def test_refuses_a_photo_outside_the_generated_directory(self):
        foreign = self.base / 'foreign.png'
        foreign.write_bytes(PHOTO)
        with self.assertRaisesRegex(ValueError, 'under /workspace/generated-images'):
            prepare(self.room, self.generated, foreign)
        self.assertFalse(self.ready.exists())

    def test_refuses_bad_or_oversized_pngs_before_publication(self):
        for bad in (b'text', PHOTO + b'\0' * MAX_PHOTO):
            with self.subTest(length=len(bad)):
                self.source.write_bytes(bad)
                with self.assertRaisesRegex(ValueError, 'PNG within 5 MiB'):
                    prepare(self.room, self.generated, self.source)
                self.assertFalse(self.ready.exists())

    def select_album(self, count):
        sources = []
        for index in range(count):
            source = self.generated / f'candidate-{index}.png'
            source.write_bytes(PHOTO + bytes([index]))
            sources.append(str(source))
        self.pending['summary'] = '天鹅在海草房前叫。\n\n我绕到俚岛镇的老巷。\n\n返程前在海边站了一会儿。'
        self.state.write_text(json.dumps({'traveling': False, 'startedAt': '2026-11-28',
                                          'pendingPush': self.pending, 'albumPhotoPaths': sources}), encoding='utf-8')
        return [Path(source) for source in sources]

    def test_album_queues_complete_selection_in_order_and_reopens_without_sources(self):
        sources = self.select_album(3)
        self.assertEqual(prepare(self.room, self.generated, album=True), 'ready')
        expected = [f'2026-11-28-{index}.png' for index in range(1, 4)]
        self.assertEqual(json.loads(self.ready.read_bytes()), {**self.pending, 'photos': expected})
        for name, path in zip(expected, sources):
            self.assertEqual((self.ready.parent / name).read_bytes(), path.read_bytes())
            path.unlink()
        self.assertEqual(prepare(self.room, self.generated, album=True), 'ready')

    def test_album_refuses_incomplete_or_duplicate_selection(self):
        self.select_album(2)
        self.assertEqual(prepare(self.room, self.generated, album=True), 'needs_photos')
        sources = self.select_album(3)
        sources[-1].write_bytes(sources[0].read_bytes())
        with self.assertRaisesRegex(ValueError, 'duplicate photos'):
            prepare(self.room, self.generated, album=True)
        self.assertFalse(self.ready.exists())
        self.assertEqual(list(self.ready.parent.glob('*.png')), [])

    def test_album_resumes_after_one_image_was_staged(self):
        sources = self.select_album(3)
        self.photo.parent.mkdir()
        (self.photo.parent / '2026-11-28-1.png').write_bytes(sources[0].read_bytes())
        self.assertEqual(prepare(self.room, self.generated, album=True), 'ready')
        self.assertTrue(self.ready.is_file())

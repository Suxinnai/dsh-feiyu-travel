from base64 import b64decode, b64encode
from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime, timezone
from hashlib import sha256
from io import BytesIO, StringIO
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch
from urllib.error import URLError

import send


OWNER = "10001"
GROUPS = ["10002", "10003", "10004", "10005"]
TRIP_ID = "2024-11-26"
PHOTO = b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=")
PHOTO_URI = "base64://" + b64encode(PHOTO).decode("ascii")
MESSAGE = [{"type": "text", "data": {"text": "正文"}},
           {"type": "image", "data": {"file": PHOTO_URI}}]


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")


class DispatchTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name) / "dsh-home"
        self.state = Path(directory.name) / "service-state"
        self.outbox = self.home / "worlds" / "dafeiyu" / "room" / "旅行" / "推送队列"
        self.outbox.mkdir(parents=True)
        self.state.mkdir()
        self.bridge = {"总开关": True, "试运行": False, "转私聊": True, "转群": True, "发图": True, "主人QQ": OWNER,
                       "NapCat": "http://onebot.test:8080", "令牌": "example-only",
                       "绑定": [{"类型": "私聊", "号码": OWNER, "会话": "owner-session"},
                                *[{"类型": "群", "号码": group, "会话": "session-" + group} for group in GROUPS]]}
        write_json(self.home / "qq-bridge-config.json", self.bridge)
        write_json(self.home / "feiyu-daily-comic.json", {"groupIds": GROUPS})
        write_json(self.state / "recipients.json", {"ownerId": OWNER, "groupIds": GROUPS})
        self.trip = {"tripId": TRIP_ID, "completedAt": "2024-11-27T19:30:00+08:00", "destination": "福建霞浦",
                     "summary": "早上查了退潮时间，日出和滩涂果然需要一起等。", "photo": f"{TRIP_ID}.png"}
        self.photo_file = self.outbox / self.trip["photo"]
        self.photo_file.write_bytes(PHOTO)
        self.outbox_record = self.outbox / f"{TRIP_ID}.json"
        write_json(self.outbox_record, self.trip)
        self.receipt = self.state / "receipts" / self.outbox_record.name
        self.panel_status = self.home / "feiyu-travel-push-status" / self.outbox_record.name
        self.sender = Mock(return_value={"status": "sent", "messageId": "123"})

    def run_pass(self, *, check=False):
        with redirect_stdout(StringIO()), redirect_stderr(StringIO()):
            return send.run(self.home, self.state, check=check, send=self.sender)

    def delivery_status(self, key):
        return json.loads(self.receipt.read_text(encoding="utf-8"))["deliveries"][key]["status"]

    def queue_album(self, count=3, **overrides):
        trip = {key: value for key, value in self.trip.items() if key != "photo"}
        names = [f"{TRIP_ID}-{index}.png" for index in range(1, count + 1)]
        photos = [PHOTO + bytes([index]) for index in range(count)]
        for name, content in zip(names, photos):
            (self.outbox / name).write_bytes(content)
        summary = "清晨去看滩涂。\n\n下午去了海边。\n\n返程路过渔港。"
        write_json(self.outbox_record, {**trip, "photos": names, "summary": summary, **overrides})
        return names, photos

    def test_one_identical_diary_and_photo_to_the_five_pinned_destinations(self):
        self.assertTrue(self.run_pass())
        self.assertTrue(self.run_pass())
        arguments = [call.args[1:] for call in self.sender.call_args_list]
        self.assertEqual([args[:2] for args in arguments],
                         [("private", OWNER), *[("group", group) for group in GROUPS]])
        message = arguments[0][2]
        self.assertTrue(all(args[2] == message for args in arguments))
        self.assertEqual([segment["type"] for segment in message], ["text", "image"])
        self.assertIn("云旅行 · 福建霞浦", message[0]["data"]["text"])
        self.assertIn(self.trip["summary"], message[0]["data"]["text"])
        self.assertEqual(message[1]["data"]["file"], PHOTO_URI)
        receipt = json.loads(self.receipt.read_text(encoding="utf-8"))
        self.assertEqual(receipt["photoSha256"], sha256(PHOTO).hexdigest())
        self.assertEqual(self.delivery_status(f"private:{OWNER}"), "sent")
        self.assertEqual(json.loads(self.panel_status.read_text(encoding="utf-8")), {
            "tripId": TRIP_ID, "sent": 5, "pending": 0, "sending": 0, "unconfirmed": 0, "total": 5,
        })

    def test_check_does_not_send_or_create_receipts(self):
        self.assertTrue(self.run_pass(check=True))
        self.sender.assert_not_called()
        self.assertFalse(self.receipt.exists())
        self.assertFalse(self.panel_status.exists())

    def test_sends_a_five_photo_album_in_order_and_keeps_paragraphs(self):
        summary = "海边的晚风。" * 40 + "\n \n" + "第二天在街上慢慢逛。" * 30 + "\n\n最后去渔港看海。"
        self.assertGreater(len(summary), 350)
        _names, photos = self.queue_album(count=5, summary=summary)
        self.assertTrue(self.run_pass())
        self.assertTrue(self.run_pass())
        self.assertEqual(self.sender.call_count, 5)
        messages = [call.args[3] for call in self.sender.call_args_list]
        message = messages[0]
        self.assertTrue(all(item == message for item in messages))
        self.assertEqual([part["type"] for part in message], ["text"] + ["image"] * 5)
        self.assertIn(summary, message[0]["data"]["text"])
        self.assertEqual([part["data"]["file"] for part in message[1:]],
                         ["base64://" + b64encode(photo).decode("ascii") for photo in photos])
        receipt = json.loads(self.receipt.read_text(encoding="utf-8"))
        self.assertEqual(receipt["photoSha256s"], [sha256(photo).hexdigest() for photo in photos])
        self.assertNotIn("photoSha256", receipt)

    def test_rejects_invalid_counts_names_repeated_photos_and_extra_fields(self):
        names, photos = self.queue_album(count=5)
        for manifest in ({"photos": names[:2]}, {"photos": names + [f"{TRIP_ID}-6.png"]},
                         {"photos": [names[1], names[0], names[2]]},
                         {"photos": [names[0], "../foreign.png", names[2]]},
                         {"photo": self.trip["photo"]}, {"summary": "风" * 651}):
            with self.subTest(manifest=manifest):
                self.queue_album(**manifest)
                self.assertFalse(self.run_pass())
        names, _photos = self.queue_album()
        (self.outbox / names[1]).write_bytes(photos[0])
        self.assertFalse(self.run_pass())
        self.sender.assert_not_called()
        self.assertFalse(self.receipt.exists())

    def test_rejects_an_album_over_total_limit_with_each_photo_under_its_limit(self):
        names, _photos = self.queue_album(count=4)
        for index, name in enumerate(names):
            largest = PHOTO + bytes([index]) * (send.PHOTO_LIMIT - len(PHOTO))
            (self.outbox / name).write_bytes(largest)
        self.assertFalse(self.run_pass())
        self.sender.assert_not_called()
        self.assertFalse(self.receipt.exists())

    def test_requires_three_to_five_album_diary_passages(self):
        for count in (1, 2, 6):
            with self.subTest(count=count):
                self.queue_album(summary="\n\n".join(["在海边走了走。"] * count))
                self.assertFalse(self.run_pass())
        self.sender.assert_not_called()
        self.assertFalse(self.receipt.exists())

    def test_album_retry_cannot_send_a_different_photo_order(self):
        names, photos = self.queue_album()
        self.sender.side_effect = [{"status": "pending"}, *[{"status": "sent", "messageId": "456"}] * 4]
        self.assertTrue(self.run_pass())
        (self.outbox / names[0]).write_bytes(photos[1])
        (self.outbox / names[1]).write_bytes(photos[0])
        self.sender.side_effect = None
        self.assertFalse(self.run_pass())
        self.assertEqual(self.sender.call_count, 5)
        self.assertEqual(self.delivery_status(f"private:{OWNER}"), "pending")
        for name, photo in zip(names, photos):
            (self.outbox / name).write_bytes(photo)
        self.assertTrue(self.run_pass())
        self.assertEqual(self.sender.call_count, 6)

    def test_existing_single_photo_receipt_cannot_replay_as_album(self):
        self.assertTrue(self.run_pass())
        original_receipt = self.receipt.read_bytes()
        self.queue_album()
        self.assertFalse(self.run_pass())
        self.assertEqual(self.sender.call_count, 5)
        self.assertEqual(self.receipt.read_bytes(), original_receipt)

    def test_loopback_override_keeps_the_configured_port_and_path(self):
        scope = send.load_scope(self.home, self.state, "http://127.0.0.1:8080")
        self.assertEqual(scope.endpoint, "http://127.0.0.1:8080")
        for bad in ("http://192.168.1.2:8080", "http://127.0.0.1:9090", "http://127.0.0.1:8080/other"):
            with self.subTest(bad=bad), self.assertRaises(send.ScopeError):
                send.load_scope(self.home, self.state, bad)

    def test_dispatch_lock_excludes_a_concurrent_dispatch(self):
        with send.dispatch_lock(self.state), self.assertRaises(OSError):
            self.run_pass()
        self.sender.assert_not_called()
        self.assertFalse(self.receipt.exists())

    def test_only_delivery_known_not_to_have_started_may_retry(self):
        self.sender.side_effect = [
            {"status": "pending"}, {"status": "unconfirmed"},
            *[{"status": "sent", "messageId": "456"}] * 4,
        ]
        self.assertTrue(self.run_pass())
        self.assertTrue(self.run_pass())
        self.assertTrue(self.run_pass())
        self.assertEqual([call.args[2] for call in self.sender.call_args_list], [OWNER, *GROUPS, OWNER])
        self.assertEqual(self.delivery_status(f"group:{GROUPS[0]}"), "unconfirmed")
        self.assertEqual(json.loads(self.panel_status.read_text(encoding="utf-8"))["unconfirmed"], 1)

    def test_interruption_keeps_ambiguous_target_and_delivers_untouched_ones(self):
        self.sender.side_effect = RuntimeError("simulated process exit")
        with self.assertRaises(RuntimeError):
            self.run_pass()
        self.assertEqual(self.delivery_status(f"private:{OWNER}"), "sending")
        self.sender.side_effect = None
        self.assertTrue(self.run_pass())
        self.assertEqual([call.args[2] for call in self.sender.call_args_list], [OWNER, *GROUPS])
        self.assertEqual(self.delivery_status(f"private:{OWNER}"), "unconfirmed")

    def test_changing_comic_allowlist_fails_closed(self):
        write_json(self.home / "feiyu-daily-comic.json", {"groupIds": [*GROUPS[:3], "10009"]})
        with self.assertRaises(send.ScopeError):
            self.run_pass()
        self.sender.assert_not_called()
        self.assertFalse(self.receipt.exists())

    def test_disabled_qq_images_prevent_the_whole_push(self):
        write_json(self.home / "qq-bridge-config.json", dict(self.bridge, 发图=False))
        with self.assertRaises(send.ScopeError):
            self.run_pass()
        self.sender.assert_not_called()
        self.assertFalse(self.receipt.exists())

    def test_configuration_change_during_first_send_stops_rest_of_pass(self):
        def change_scope(*_):
            self.bridge["令牌"] = "new-auth"
            write_json(self.home / "qq-bridge-config.json", self.bridge)
            return {"status": "sent", "messageId": "123"}

        self.sender.side_effect = change_scope
        with self.assertRaises(send.ScopeError):
            self.run_pass()
        self.assertEqual(self.sender.call_count, 1)
        self.assertEqual(self.delivery_status(f"private:{OWNER}"), "sent")
        self.sender.side_effect = None
        self.assertTrue(self.run_pass())
        self.assertEqual([call.args[2] for call in self.sender.call_args_list], [OWNER, *GROUPS])

    def test_blocks_mentions_links_and_account_numbers(self):
        for summary in ("见 @群友", "来源 https://example.test", "提供的 QQ 7654321", "过去[CQ:at,qq=1]看了看"):
            with self.subTest(summary=summary):
                write_json(self.outbox_record, dict(self.trip, summary=summary))
                self.assertFalse(self.run_pass())
        self.sender.assert_not_called()

    def test_changed_summary_cannot_resume_with_a_different_message(self):
        self.assertTrue(self.run_pass())
        write_json(self.outbox_record, dict(self.trip, summary="临时改了一段内容。"))
        self.assertFalse(self.run_pass())
        self.assertEqual(self.sender.call_count, 5)

    def test_missing_corrupt_oversized_or_mismatched_photo_prevents_send(self):
        self.photo_file.unlink()
        self.assertFalse(self.run_pass())
        for invalid in (b"not an image", b"\xff\xd8\xff" + b"0" * 12, PHOTO + b"0" * send.PHOTO_LIMIT):
            with self.subTest(size=len(invalid)):
                self.photo_file.write_bytes(invalid)
                self.assertFalse(self.run_pass())
        self.sender.assert_not_called()
        self.assertFalse(self.receipt.exists())

    def test_rejects_a_path_or_other_trips_photo(self):
        for name in (f"../{TRIP_ID}.png", "2024-11-25.png", f"{TRIP_ID}.gif"):
            with self.subTest(name=name):
                write_json(self.outbox_record, dict(self.trip, photo=name))
                self.assertFalse(self.run_pass())
        self.sender.assert_not_called()

    def test_rejects_a_photo_symlink(self):
        external = self.state / "elsewhere.png"
        external.write_bytes(PHOTO)
        self.photo_file.unlink()
        try:
            self.photo_file.symlink_to(external)
        except (NotImplementedError, OSError):
            self.skipTest("Creating symbolic links is unavailable for this user")
        self.assertFalse(self.run_pass())
        self.sender.assert_not_called()
        self.assertFalse(self.receipt.exists())

    def test_changed_photo_cannot_resume_pending_targets(self):
        self.sender.side_effect = [{"status": "pending"}, *[{"status": "sent", "messageId": "456"}] * 4]
        self.assertTrue(self.run_pass())
        self.photo_file.write_bytes(PHOTO + b"altered")
        self.sender.side_effect = None
        self.assertFalse(self.run_pass())
        self.assertEqual(self.sender.call_count, 5)
        self.assertEqual(self.delivery_status(f"private:{OWNER}"), "pending")
        self.photo_file.write_bytes(PHOTO)
        self.assertTrue(self.run_pass())
        self.assertEqual(self.sender.call_count, 6)

    def test_holds_legacy_text_only_records_and_does_not_replay_their_receipts(self):
        record = dict(self.trip)
        del record["photo"]
        write_json(self.outbox_record, record)
        self.assertFalse(self.run_pass())
        self.sender.assert_not_called()
        self.assertFalse(self.receipt.exists())
        write_json(self.outbox_record, self.trip)
        _trip_id, text, _photo = send.load_trip(self.outbox_record, datetime.now(timezone.utc))
        saved = {"tripId": TRIP_ID, "messageSha256": sha256(text.encode()).hexdigest(), "deliveries": {
            f"private:{OWNER}": {"status": "sent", "messageId": "99"},
            **{f"group:{group}": {"status": "pending"} for group in GROUPS},
        }}
        write_json(self.receipt, saved)
        self.assertFalse(self.run_pass())
        self.sender.assert_not_called()
        self.assertEqual(json.loads(self.receipt.read_text(encoding="utf-8")), saved)


class OneBotTests(unittest.TestCase):
    def test_sends_photo_and_diary_in_one_request_and_validates_message_id(self):
        opener = Mock()
        scope = send.Scope("http://onebot.test", "example-only", ())
        opener.open.return_value = BytesIO(b'{"status":"ok","retcode":0,"data":{"message_id":-7}}')
        with patch("send.build_opener", return_value=opener):
            self.assertEqual(send.send_one(scope, "group", GROUPS[0], MESSAGE), {"status": "sent", "messageId": "-7"})
        opener.open.assert_called_once()
        request = opener.open.call_args.args[0]
        self.assertEqual(request.full_url, "http://onebot.test/send_group_msg")
        self.assertEqual(request.get_header("Authorization"), "Bearer example-only")
        self.assertEqual(json.loads(request.data), {"group_id": int(GROUPS[0]), "message": MESSAGE})

    def test_connection_refused_may_retry_but_timeout_is_ambiguous(self):
        opener = Mock()
        opener.open.side_effect = [URLError(ConnectionRefusedError()), TimeoutError()]
        scope = send.Scope("http://onebot.test", "example-only", ())
        with patch("send.build_opener", return_value=opener):
            self.assertEqual(send.send_one(scope, "private", OWNER, MESSAGE), {"status": "pending"})
            self.assertEqual(send.send_one(scope, "private", OWNER, MESSAGE), {"status": "unconfirmed"})


if __name__ == "__main__":
    unittest.main()

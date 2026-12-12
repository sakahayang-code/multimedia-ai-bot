import importlib.util
import os
import unittest
from unittest.mock import patch

WORKER_PATH = os.path.join(os.path.dirname(os.path.dirname(__file__)), "termux-auto-clipper", "worker.py")
SPEC = importlib.util.spec_from_file_location("auto_clipper_worker", WORKER_PATH)
WORKER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(WORKER)
WORKER.GEMINI_KEYS = ["AIza" + "T" * 30]
WORKER.GEMINI_KEY = WORKER.GEMINI_KEYS[0]


class NetworkRetryTests(unittest.TestCase):
    def test_request_json_retries_http_503_then_succeeds(self):
        calls = []

        def fake_urlopen(req, timeout=60):
            calls.append(req)
            if len(calls) == 1:
                raise WORKER.urllib.error.HTTPError(
                    req.full_url, 503, "Unavailable", {"Retry-After": "0"}, None
                )
            import io
            return io.BytesIO(b'{"ok":true}')

        with (
            patch.object(WORKER.urllib.request, "urlopen", side_effect=fake_urlopen),
            patch.object(WORKER.time, "sleep") as sleep,
        ):
            result = WORKER.request_json("https://example.test/api")
        self.assertEqual(result, {"ok": True})
        self.assertEqual(len(calls), 2)
        sleep.assert_called_once_with(0.0)

    def test_request_json_does_not_retry_permanent_http_400(self):
        calls = []

        def fake_urlopen(req, timeout=60):
            calls.append(req)
            raise WORKER.urllib.error.HTTPError(req.full_url, 400, "Bad Request", {}, None)

        with patch.object(WORKER.urllib.request, "urlopen", side_effect=fake_urlopen), \
             patch.object(WORKER.time, "sleep") as sleep:
            with self.assertRaises(RuntimeError) as raised:
                WORKER.request_json("https://example.test/api")
        self.assertIn("HTTP 400 pada https://example.test/api", str(raised.exception))
        self.assertEqual(len(calls), 1)
        sleep.assert_not_called()

    def test_http_error_redacts_query_and_telegram_token(self):
        error = WORKER.urllib.error.HTTPError(
            "https://example.test/api?key=secret", 404, "Not Found", {},
            __import__("io").BytesIO(b'{"error":"bad key=secret"}')
        )
        with patch.object(WORKER, "GEMINI_KEY", "secret"):
            message = str(WORKER._format_http_error(
                error, "https://api.telegram.org/file/bot12345:SECRET/file.mp4"
            ))
        self.assertIn("HTTP 404", message)
        self.assertIn("https://api.telegram.org/file/bot[REDACTED]/file.mp4", message)
        self.assertNotIn("SECRET", message)
        self.assertNotIn("key=secret", message)

    def test_request_json_retries_temporary_network_error(self):
        calls = []

        def fake_urlopen(req, timeout=60):
            calls.append(req)
            if len(calls) == 1:
                raise WORKER.urllib.error.URLError("temporary DNS failure")
            import io
            return io.BytesIO(b'{"connected":true}')

        with patch.object(WORKER.urllib.request, "urlopen", side_effect=fake_urlopen), \
             patch.object(WORKER.time, "sleep") as sleep:
            result = WORKER.request_json("https://example.test/api")
        self.assertEqual(result, {"connected": True})
        self.assertEqual(len(calls), 2)
        sleep.assert_called_once_with(1)


class GeminiModelFallbackTests(unittest.TestCase):

    def test_gemini_retries_retired_model_with_flash_lite(self):
        original_model = WORKER.GEMINI_MODEL
        WORKER.GEMINI_MODEL = "gemini-2.5-flash"
        calls = []

        def fake_request(url, method, data, headers, timeout):
            calls.append(url)
            if len(calls) == 1:
                raise RuntimeError(
                    "HTTP 404: This model is no longer available to new users."
                )
            return {"ok": True}

        try:
            with patch.object(WORKER, "request_json", side_effect=fake_request):
                result = WORKER.gemini_generate_content(b"{}")
            self.assertEqual(result, {"ok": True})
            self.assertIn("/models/gemini-2.5-flash:generateContent", calls[0])
            self.assertIn("/models/gemini-3.8-flash:generateContent", calls[1])
            self.assertEqual(WORKER.GEMINI_MODEL, "gemini-3.8-flash")
        finally:
            WORKER.GEMINI_MODEL = original_model

    def test_gemini_does_not_fallback_for_unrelated_http_404(self):
        original_model = WORKER.GEMINI_MODEL
        WORKER.GEMINI_MODEL = "custom-model"
        try:
            with patch.object(
                WORKER, "request_json",
                side_effect=RuntimeError("HTTP 404: unrelated endpoint not found")
            ) as request:
                with self.assertRaises(RuntimeError):
                    WORKER.gemini_generate_content(b"{}")
            request.assert_called_once()
            self.assertEqual(WORKER.GEMINI_MODEL, "custom-model")
        finally:
            WORKER.GEMINI_MODEL = original_model

    def test_gemini_falls_back_for_canonical_model_not_found_response(self):
        original_model = WORKER.GEMINI_MODEL
        WORKER.GEMINI_MODEL = "retired-model"
        calls = []

        def fake_request(url, method, data, headers, timeout):
            calls.append(url)
            if len(calls) == 1:
                raise RuntimeError(
                    "HTTP 404: models/retired-model is not found for API version v1beta"
                )
            return {"ok": True}

        try:
            with patch.object(WORKER, "request_json", side_effect=fake_request):
                result = WORKER.gemini_generate_content(b"{}")
            self.assertEqual(result, {"ok": True})
            self.assertEqual(len(calls), 2)
            self.assertIn("/models/gemini-3.8-flash:generateContent", calls[1])
        finally:
            WORKER.GEMINI_MODEL = original_model


class SegmentedAnalysisTests(unittest.TestCase):
    def test_short_video_uses_one_segment(self):
        self.assertEqual(WORKER.segment_window_starts(300), [0.0])

    def test_video_longer_than_window_uses_overlapping_segments(self):
        starts = WORKER.segment_window_starts(1000)
        self.assertEqual(starts, [0.0, 475.0, 950.0])
        self.assertEqual(starts[1] - starts[0], 475.0)

    def test_tiny_final_tail_does_not_create_unhelpful_segment(self):
        self.assertEqual(WORKER.segment_window_starts(481), [0.0])

    def test_candidates_are_ranked_and_overlaps_removed(self):
        clips = [
            {"start": 0, "end": 30, "score": 60},
            {"start": 25, "end": 50, "score": 90},
            {"start": 55, "end": 80, "score": 70},
        ]
        selected = WORKER.select_non_overlapping_clips(clips)
        self.assertEqual([clip["score"] for clip in selected], [90.0, 70.0])
        self.assertTrue(selected[0]["start"] >= 0)
        self.assertGreaterEqual(selected[1]["start"], selected[0]["end"])

    def test_duplicate_ranges_keep_the_higher_score(self):
        clips = [
            {"start": 100, "end": 130, "score": 45},
            {"start": 101, "end": 129, "score": 88},
        ]
        selected = WORKER.select_non_overlapping_clips(clips)
        self.assertEqual(len(selected), 1)
        self.assertEqual(selected[0]["score"], 88.0)


class LeaseSafetyTests(unittest.TestCase):
    def test_heartbeat_failure_marks_lease_lost_and_stops_heartbeat_loop(self):
        stop_event = WORKER.threading.Event()
        lease_lost_event = WORKER.threading.Event()
        with patch.object(WORKER, "heartbeat_job", side_effect=RuntimeError("lease expired")):
            WORKER.heartbeat_loop("12345678-job", stop_event, lease_lost_event)
        self.assertTrue(lease_lost_event.is_set())

    def test_run_does_not_start_subprocess_after_lease_is_lost(self):
        lost_event = WORKER.threading.Event()
        lost_event.set()
        previous_event = WORKER.ACTIVE_LEASE_LOST_EVENT
        WORKER.ACTIVE_LEASE_LOST_EVENT = lost_event
        try:
            with patch.object(WORKER.subprocess, "Popen") as popen:
                with self.assertRaisesRegex(RuntimeError, "Lease pekerjaan hilang"):
                    WORKER.run(["ffmpeg", "-version"], timeout=5)
                popen.assert_not_called()
        finally:
            WORKER.ACTIVE_LEASE_LOST_EVENT = previous_event


    def test_gemini_diagnostics_only_accept_models_supporting_generate_content(self):
        models = [
            {"name": "models/gemini-main", "supportedGenerationMethods": ["embedContent"]},
            {"name": "models/gemini-fallback", "supportedGenerationMethods": ["generateContent"]},
            {"name": "models/gemini-chat", "supportedGenerationMethods": ["generateContent"]},
        ]
        available = WORKER.available_gemini_models(
            models, ["gemini-main", "gemini-fallback", "gemini-chat", "gemini-fallback"]
        )
        self.assertEqual(available, ["gemini-fallback", "gemini-chat"])

    def test_report_failure_preserves_useful_ytdlp_diagnostic_detail(self):
        message = "yt-dlp failed: " + ("extractor diagnostic " * 100)
        with patch.object(WORKER, "request_json") as request:
            WORKER.report_failure("12345678-job", message)
        payload = __import__("json").loads(request.call_args.args[2].decode())
        self.assertEqual(len(payload["error"]), 900)
        self.assertTrue(payload["error"].startswith("yt-dlp failed: "))


    def test_daily_gemini_quota_is_not_retried(self):
        calls = []
        body = b'{"error":{"message":"Quota exceeded for metric generate_content_free_tier_requests; per day limit exceeded"}}'

        def fake_urlopen(req, timeout=60):
            calls.append(req)
            raise WORKER.urllib.error.HTTPError(
                req.full_url, 429, "Too Many Requests", {}, __import__("io").BytesIO(body)
            )

        with (
            patch.object(WORKER.urllib.request, "urlopen", side_effect=fake_urlopen),
            patch.object(WORKER.time, "sleep") as sleep,
        ):
            with self.assertRaisesRegex(RuntimeError, "GEMINI_QUOTA_EXCEEDED"):
                WORKER.request_json(
                    "https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent"
                )
        self.assertEqual(len(calls), 1)
        sleep.assert_not_called()

    def test_daily_quota_rotates_to_next_api_key(self):
        original_model = WORKER.GEMINI_MODEL
        original_candidates = WORKER.FALLBACK_GEMINI_MODELS
        original_keys = WORKER.GEMINI_KEYS
        original_key = WORKER.GEMINI_KEY
        WORKER.GEMINI_MODEL = "gemini-primary"
        WORKER.FALLBACK_GEMINI_MODELS = ("gemini-fallback-a", "gemini-fallback-b")
        WORKER.GEMINI_KEYS = ["AIza" + "A" * 30, "AIza" + "B" * 30]
        WORKER.GEMINI_KEY = WORKER.GEMINI_KEYS[0]
        calls = []

        def fake_request(url, method, data, headers, timeout):
            calls.append(url)
            if "key=" + WORKER.GEMINI_KEYS[1] in url:
                return {"ok": True}
            raise RuntimeError("GEMINI_QUOTA_EXCEEDED: daily quota exceeded")

        try:
            with patch.object(WORKER, "request_json", side_effect=fake_request):
                result = WORKER.gemini_generate_content(b"{}")
            self.assertEqual(result, {"ok": True})
            self.assertEqual(len(calls), 2)
            self.assertIn("gemini-primary", calls[0])
            self.assertIn("gemini-primary", calls[1])
            self.assertIn(WORKER.GEMINI_KEYS[1], calls[1])
        finally:
            WORKER.GEMINI_MODEL = original_model
            WORKER.FALLBACK_GEMINI_MODELS = original_candidates
            WORKER.GEMINI_KEYS = original_keys
            WORKER.GEMINI_KEY = original_key

    def test_all_daily_quotas_return_clear_terminal_error(self):
        original_model = WORKER.GEMINI_MODEL
        original_candidates = WORKER.FALLBACK_GEMINI_MODELS
        WORKER.GEMINI_MODEL = "gemini-primary"
        WORKER.FALLBACK_GEMINI_MODELS = ("gemini-fallback-a",)
        try:
            with patch.object(
                WORKER, "request_json",
                side_effect=RuntimeError("GEMINI_QUOTA_EXCEEDED: daily quota exceeded")
            ):
                with self.assertRaisesRegex(RuntimeError, "GEMINI_QUOTA_EXHAUSTED"):
                    WORKER.gemini_generate_content(b"{}")
        finally:
            WORKER.GEMINI_MODEL = original_model
            WORKER.FALLBACK_GEMINI_MODELS = original_candidates


if __name__ == "__main__":
    unittest.main()

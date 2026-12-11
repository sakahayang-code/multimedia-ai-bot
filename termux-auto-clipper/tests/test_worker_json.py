import importlib.util
import os
import unittest
from unittest import mock
import tempfile


WORKER_PATH = os.path.join(os.path.dirname(__file__), "..", "worker.py")
SPEC = importlib.util.spec_from_file_location("clipper_worker", WORKER_PATH)
WORKER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(WORKER)


class GeminiJsonParsingTests(unittest.TestCase):
    def test_plain_json(self):
        parsed = WORKER.parse_gemini_json('{"clips":[]}', 1)
        self.assertEqual(parsed, {"clips": []})

    def test_markdown_fence(self):
        parsed = WORKER.parse_gemini_json(' ```json\n{"clips":[]}\n``` ', 2)
        self.assertEqual(parsed, {"clips": []})

    def test_json_surrounded_by_prose(self):
        parsed = WORKER.parse_gemini_json('Hasil analisis:\n{"clips":[]}\nSelesai.', 3)
        self.assertEqual(parsed, {"clips": []})

    def test_braces_inside_string_do_not_end_object(self):
        parsed = WORKER.parse_gemini_json(
            'Tambahan {"clips":[{"title":"contoh {teks}","reason":"aman"}]} selesai',
            4,
        )
        self.assertEqual(parsed["clips"][0]["title"], "contoh {teks}")

    def test_empty_response_raises_retryable_value_error(self):
        with self.assertRaises(ValueError):
            WORKER.parse_gemini_json("", 5)

    def test_invalid_json_raises(self):
        with self.assertRaises(ValueError):
            WORKER.parse_gemini_json('{"clips":[', 5)

    def test_wrong_top_level_shape_raises(self):
        with self.assertRaises(ValueError):
            WORKER.parse_gemini_json('{"items":[]}', 6)


class GeminiRetryTests(unittest.TestCase):
    def _run_analysis_with_responses(self, responses):
        def fake_run(args, **kwargs):
            with open(args[-1], "wb") as audio_file:
                audio_file.write(b"test audio payload")
            return mock.Mock(stdout="")

        with tempfile.TemporaryDirectory() as folder:
            patches = [
                mock.patch.object(WORKER, "segment_window_starts", return_value=[0]),
                mock.patch.object(WORKER, "probe_duration", return_value=20.0),
                mock.patch.object(WORKER, "run", side_effect=fake_run),
                mock.patch.object(WORKER, "gemini_generate_content", side_effect=responses),
            ]
            with patches[0], patches[1], patches[2], patches[3] as gemini:
                clips = WORKER.analyze_with_gemini("source.mp4", 20.0, folder)
                return clips, gemini.call_count

    @staticmethod
    def _valid_response():
        text = '{"clips":[{"start":0,"end":15,"score":90,"title":"Klip","reason":"Momen kuat"}]}'
        return {"candidates": [{"content": {"parts": [{"text": text}]}}]}

    def test_invalid_json_triggers_retry_then_succeeds(self):
        bad = {"candidates": [{"content": {"parts": [{"text": '{"clips":['}]}}]}
        clips, calls = self._run_analysis_with_responses([bad, self._valid_response()])
        self.assertEqual(calls, 2)
        self.assertEqual(len(clips), 1)

    def test_empty_response_triggers_retry_then_succeeds(self):
        empty = {"candidates": [{"content": {"parts": [{"text": ""}]}}]}
        clips, calls = self._run_analysis_with_responses([empty, self._valid_response()])
        self.assertEqual(calls, 2)
        self.assertEqual(len(clips), 1)

    def test_missing_candidate_content_triggers_retry_then_succeeds(self):
        missing = {"promptFeedback": {"blockReason": "OTHER"}}
        clips, calls = self._run_analysis_with_responses([missing, self._valid_response()])
        self.assertEqual(calls, 2)
        self.assertEqual(len(clips), 1)


if __name__ == "__main__":
    unittest.main()

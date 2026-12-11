import importlib.util
import os
import unittest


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
            'Tambahan {"clips":[{"title":"contoh {teks}","reason":"kutip \\" aman"}]} selesai',
            4,
        )
        self.assertEqual(parsed["clips"][0]["title"], "contoh {teks}")

    def test_invalid_json_raises(self):
        with self.assertRaises(ValueError):
            WORKER.parse_gemini_json('{"clips":[', 5)

    def test_wrong_top_level_shape_raises(self):
        with self.assertRaises(ValueError):
            WORKER.parse_gemini_json('{"items":[]}', 6)


if __name__ == "__main__":
    unittest.main()

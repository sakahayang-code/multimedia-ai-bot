import importlib.util
import os
import unittest

WORKER_PATH = os.path.join(os.path.dirname(os.path.dirname(__file__)), "termux-auto-clipper", "worker.py")
SPEC = importlib.util.spec_from_file_location("auto_clipper_worker", WORKER_PATH)
WORKER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(WORKER)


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


if __name__ == "__main__":
    unittest.main()

import unittest

from rag.hybrid import tokenize


class BilingualTokensTest(unittest.TestCase):
    def test_mixed_script_identifier(self):
        terms = tokenize("登录会话 uses SESSION_TTL_SECONDS.")
        for expected in ("登录", "会话", "uses", "session_ttl_seconds", "session", "ttl", "seconds"):
            self.assertIn(expected, terms)
        self.assertNotIn(".", terms)

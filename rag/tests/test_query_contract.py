import io
import json
import sys
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

from llama_index.core.schema import NodeWithScore, TextNode
import query


class QueryContractTest(unittest.TestCase):
    def test_generation_failure_preserves_evidence_and_bad_citation_fails(self):
        hit = NodeWithScore(node=TextNode(text="30 minutes", metadata={"file_path": "session.md"}), score=0.9)
        for unavailable in [True, False]:
            with self.subTest(unavailable=unavailable), patch.object(sys, "argv", ["query", "-q", "session?", "--json"]), \
                 patch.object(query, "load_pair", return_value=(None, None)), \
                 patch.object(query, "retrieve", return_value=[hit]), \
                 patch("rag.llm.build_llm", return_value=None), \
                 patch("rag.llm.ask", side_effect=ConnectionError() if unavailable else None,
                       return_value="30 minutes [9]"), redirect_stdout(io.StringIO()) as output:
                if unavailable:
                    query.main()
                else:
                    with self.assertRaises(SystemExit) as exc:
                        query.main()
                    self.assertEqual(exc.exception.code, 1)
                result = json.loads(output.getvalue())
                self.assertIsNone(result["answer"])
                self.assertEqual(result["citations"][0]["file"], "session.md")
                self.assertIn("unavailable" if unavailable else "out-of-range",
                              result["llm_error"] if unavailable else result["error"])

import unittest
from llama_index.core.schema import NodeWithScore, TextNode

from compare import check_answer
from rag.hybrid import BM25Retriever


class ComparisonTest(unittest.TestCase):
    def test_citation_support(self):
        login = TextNode(text="登录会话有效期为 30 分钟。", metadata={"file_path": "docs/session-rules.md"})
        payment = TextNode(text="支付会话有效期为 5 分钟。", metadata={"file_path": "docs/payment-session.md"})
        hits = [NodeWithScore(node=n, score=1.0) for n in [payment, login]]
        template = "The login session is valid for {} minutes. [{}]"
        minutes, refs = check_answer(template.format(30, 2), hits)
        self.assertEqual((minutes, refs[0]["index"]), (30, 2))
        for invalid in [template.format(30, 3), template.format(5, 1), template.format(20, 2), "30 minutes"]:
            with self.assertRaises(ValueError):
                check_answer(invalid, hits)

    def test_keyword_filter_precedes_limit(self):
        nodes = [TextNode(text="login session", metadata={"doc_type": kind}) for kind in ["doc", "code"]]
        hits = BM25Retriever(nodes).retrieve("login", 1, "code")
        self.assertEqual([hit.node.id_ for hit in hits], [nodes[1].id_])

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from llama_index.core import Document
from llama_index.core.embeddings import MockEmbedding

from rag import store


class GenerationTest(unittest.TestCase):
    def test_atomic_replacement_and_reload_checks(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(store, "get_embedding",
                                                                 return_value=MockEmbedding(embed_dim=4)):
            root = Path(tmp)
            docs = [Document(text="session expiry", metadata={"file_path": "session.py", "doc_type": "code"})]
            nodes = store.chunk_documents(docs)
            self.assertEqual(nodes[0].id_, store.chunk_documents(docs)[0].id_)
            first = store.publish(nodes, root)
            with patch.object(store, "save_bm25", side_effect=OSError("disk full")):
                with self.assertRaises(OSError):
                    store.publish(nodes, root)
            self.assertEqual((root / "CURRENT").read_text().strip(), first["generation"])
            with patch("rag.hybrid.BM25Okapi.__init__", side_effect=AssertionError("unexpected refit")):
                _, bm25 = store.load_pair(root)
                self.assertEqual(bm25.retrieve("session")[0].node.id_, nodes[0].id_)
            with patch.object(store, "EMBED_MODEL", "different-model-same-dimension"):
                with self.assertRaisesRegex(ValueError, "model mismatch"):
                    store.load_pair(root)
            generation = root / "generations" / first["generation"]
            manifest = generation / "manifest.json"
            manifest.write_text(json.dumps({**first, "dimension": 99}))
            with self.assertRaisesRegex(ValueError, "dimension mismatch"):
                store.load_pair(root)
            manifest.write_text(json.dumps(first))
            nodes[0].id_ = "different-id"
            store.save_bm25(nodes, generation / store.BM25_FILE)
            with self.assertRaisesRegex(ValueError, "node IDs"):
                store.load_pair(root)

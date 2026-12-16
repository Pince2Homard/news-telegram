import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from tools.scheduler_claim import claim


class ClaimTest(unittest.TestCase):
    def test_isolated_receipts(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            subprocess.run(["git", "init", "--bare", str(root / "server")], check=True)
            start = os.getcwd()
            try:
                for i, expected in enumerate((True, False, True, False)):
                    work = root / str(i)
                    subprocess.run(["git", "init", str(work)], check=True)
                    os.chdir(work)
                    self.assertEqual(claim("request-2" if i == 2 else "request-1",
                                           str(root / "server")), expected)
            finally:
                os.chdir(start)

    def test_bad_id(self):
        with self.assertRaises(ValueError):
            claim("unsafe id!")

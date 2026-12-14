import pathlib
import runpy
import unittest

m=runpy.run_path(str(pathlib.Path(__file__).with_name("shs-private-review-input.py")))
prepare=m["prepare"]

class PrivateReviewTests(unittest.TestCase):
    def test_preserve_identifiers_and_defer_invalid(self):
        pairs, report=prepare([("example one","000000000001","00-000001"),("example two","123","00-000002"),("example three","000000000003","unconfirmed")])
        self.assertEqual(pairs,[("000000000001","00-000001")])
        self.assertEqual(report["deferred_rows"],2)
        self.assertNotIn("000000000001",str(report))

    def test_duplicate_identifier_or_name_is_deferred(self):
        pairs,report=prepare([("example a","000000000001","00-000001"),("example b","000000000001","00-000002"),("example c","000000000003","00-000003"),("example c","000000000004","00-000004")])
        self.assertEqual(pairs,[])
        self.assertEqual(report["issues"]["duplicate_or_ambiguous_source"],4)

if __name__=="__main__":unittest.main()

"""Synthetic fixtures only; never use actual learner names or identifiers."""
import io
import json
import pathlib
import runpy
import unittest
from unittest.mock import patch
import zipfile

mod = runpy.run_path(str(pathlib.Path(__file__).with_name('shs-supplement-preflight.py')))
rows = mod['rows']
compare = mod['compare']


class SupplementalReviewTests(unittest.TestCase):
    def test_supported_identifier_layout_preserves_string_shape(self):
        layout, data = rows({'B11':'LRN No.', 'C11':'Student ID','D11':'Student Name','A13':'1.0','D13':'Example Learner','B13':'000000000001','C13':'00-000001'})
        self.assertEqual(layout,'lrn_and_school_id')
        self.assertEqual(data,[('example learner','000000000001','00-000001')])

    def test_unsupported_and_empty_are_distinct(self):
        self.assertEqual(rows({}), ('unsupported', []))
        self.assertEqual(rows({'A2':'Male','C2':'Female'}), ('two_column', []))

    def test_no_private_values_in_aggregate(self):
        base = {'A2':'Male','C2':'Female'}
        for i in range(3,8):
            base['A'+str(i)] = str(i-2)
            base['B'+str(i)] = 'Synthetic Learner '+str(i)
        archive = io.BytesIO()
        with zipfile.ZipFile(archive,'w') as z:
            z.writestr('private-sheet.xlsx',b'fixture')
            z.writestr('private-file.xls',b'fixture')
        with patch.dict(compare.__globals__, {'sheets':lambda raw: iter([('private-name',base)])}):
            report = compare(b'baseline',archive.getvalue())
        self.assertFalse(report['identity_authorized'])
        self.assertFalse(report['production_writes'])
        item = report['files'][0]['sheets'][0]
        self.assertEqual(item['candidate_rows'],5)
        self.assertEqual(item['suggested_baseline_sheet'],1)
        self.assertEqual(report['files'][1]['status'],'manual_format_review')
        text = json.dumps(report)
        for secret in ('Synthetic Learner','synthetic learner','private-name','private-sheet','private-file'):
            self.assertNotIn(secret,text)

    def test_name_overlap_is_not_authorization(self):
        layout,data=rows({'A2':'Male','C2':'Female','A3':'1','B3':'Example Learner'})
        self.assertEqual(layout,'two_column')
        self.assertEqual(data,[('example learner','','')])


if __name__ == '__main__':
    unittest.main()

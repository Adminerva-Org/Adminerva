import pathlib
import runpy
import unittest

m=runpy.run_path(str(pathlib.Path(__file__).with_name('shs-schedule-preflight.py')))
inspect_grid=m['inspect_grid']
section=m['section']

def grid(kind):
    h=12 if kind=='class' else 11
    c={(7,1):'CLASS PROGRAM' if kind=='class' else "TEACHER'S PROGRAM",(8,1):'2nd Semester - SY 2026 - 2027',(9,1):'Grade 11 ICT- Example' if kind=='class' else 'Ms. Synthetic Teacher',(h,1):'Time'}
    c.update({(h,i):v for i,v in enumerate(('Monday','Tuesday','Wednesday','Thursday','Friday'),2)})
    c.update({(h+1,1):'12:40 - 1:30',(h+1,2):'Example Subject',(h+2,2):'Ms. Synthetic Teacher' if kind=='class' else '11 - Example'})
    return c

class SchedulePreflightTests(unittest.TestCase):
    def test_class_and_teacher_match(self):
        a=inspect_grid(grid('class'))[1][0]
        b=inspect_grid(grid('teacher'))[1][0]
        self.assertEqual(a[1:],b[1:])

    def test_unpaired_activity_not_teaching(self):
        c=grid('class')
        c[(13,3)]='Assembly'
        blocks,pairs=inspect_grid(c)
        self.assertEqual(len(pairs),1)
        self.assertEqual(blocks[0]['unpaired_occupied_cells'],1)

    def test_invalid_header(self):
        c=grid('class');c[(12,2)]='Tuesday'
        blocks,pairs=inspect_grid(c)
        self.assertFalse(blocks[0]['header_valid'])
        self.assertEqual(pairs,[])

    def test_grade_and_alias_boundary(self):
        self.assertNotEqual(section('11 - Example'),section('12 - Example'))
        self.assertNotEqual(section('11 - Example'),section('11 - Ex.'))

if __name__=='__main__':unittest.main()

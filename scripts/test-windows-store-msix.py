"""Focused synthetic OPC/MSIX validation, no real publisher or executable."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
import zipfile

SPEC=importlib.util.spec_from_file_location("msix",Path(__file__).with_name("prepare-windows-store-msix.py"))
msix=importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(msix)

class PackageParts(unittest.TestCase):
    def test_actual_makeappx_uri_names(self):
        with tempfile.TemporaryDirectory() as d:
            project=Path(d)
            (project/"package.json").write_text(json.dumps({"version":"0.2.0"}))
            stage=project/"dist-store-staging/win-unpacked"
            (stage/"resources").mkdir(parents=True)
            (stage/"Adminerva Desktop School Pilot.exe").write_bytes(b"synthetic")
            (stage/"resources/app.asar").write_bytes(b"synthetic")
            assets=project/"build/appx"
            assets.mkdir(parents=True)
            for name in ("StoreLogo.png","Square44x44Logo.png","Square150x150Logo.png"):
                (assets/name).write_bytes(b"fixture")
            msix.prepare(project,"fixture")
            output=project/"fixture.msix"
            with zipfile.ZipFile(output,"w") as z:
                for f in stage.rglob("*"):
                    if f.is_file():
                        z.write(f,f.relative_to(stage).as_posix().replace(" ","%20"))
                z.writestr("AppxBlockMap.xml","fixture")
            msix.verify(project,output,"fixture")
            with zipfile.ZipFile(output,"a") as z:
                z.writestr("Adminerva Desktop School Pilot.exe","alias")
            with self.assertRaisesRegex(ValueError,"Duplicate"):
                msix.verify(project,output,"fixture")

    def test_unsafe_part_names(self):
        for name in ("../payload","a/%2e%2e/b","a%2fb","a%5cb","a%00b","a%zz","a//b"):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as d:
                file=Path(d)/"test.zip"
                with zipfile.ZipFile(file,"w") as z: z.writestr(name,"fixture")
                with zipfile.ZipFile(file) as z:
                    with self.assertRaises(ValueError): msix.archive_parts(z)

if __name__=="__main__":
    unittest.main()

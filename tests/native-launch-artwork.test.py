"""Exercise the existing native artwork generator against disposable build templates."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from xml.etree import ElementTree as ET
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SPEC = importlib.util.spec_from_file_location("native_icons", ROOT / "scripts/generate-native-icons.py")
GEN = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(GEN)

class LaunchArtworkTest(unittest.TestCase):
    def android_project(self, root, channel):
        (root / "adminerva-pilot-build.json").write_text(json.dumps({"channel": channel}))
        res = root / "android/app/src/main/res"
        values = res / "values"
        values.mkdir(parents=True)
        styles = values / "styles.xml"
        styles.write_text('<resources><style name="AppTheme.NoActionBar" parent="Theme.AppCompat.DayNight.NoActionBar"/><style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen"><item name="android:background">@drawable/splash</item></style></resources>')
        return res, styles

    def test_android_school_and_production(self):
        for channel in ("school-android", "production-android"):
            with tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                res, styles = self.android_project(root, channel)
                GEN.android(root)
                GEN.android(root)
                theme = ET.parse(styles).getroot().find("./style[@name='AppTheme.NoActionBarLaunch']")
                items = {item.get("name"): item.text for item in theme}
                self.assertEqual(len(theme), 3)
                self.assertEqual(items["windowSplashScreenBackground"], "@color/adminerva_launcher_background")
                self.assertEqual(items["windowSplashScreenAnimatedIcon"], "@drawable/adminerva_launch_mark")
                self.assertEqual(items["postSplashScreenTheme"], "@style/AppTheme.NoActionBar")
                with Image.open(res / "drawable-nodpi/adminerva_launch_mark.png") as mark:
                    self.assertEqual(mark.size, (432, 432))
                    self.assertTrue(mark.getbbox())
                    self.assertEqual(mark.getpixel((0, 0))[3], 0)

    def test_engineering_android_launch_unchanged(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            res, styles = self.android_project(root, "engineering")
            original = styles.read_bytes()
            GEN.android(root)
            self.assertEqual(styles.read_bytes(), original)
            self.assertFalse((res / "drawable-nodpi/adminerva_launch_mark.png").exists())

    def test_ios_school_launch_asset_and_constraints(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / "adminerva-pilot-build.json").write_text('{"channel":"school-ios"}')
            app = root / "ios/App/App"
            (app / "Assets.xcassets/AppIcon.appiconset").mkdir(parents=True)
            (app / "Base.lproj").mkdir()
            launch = app / "Base.lproj/LaunchScreen.storyboard"
            launch.write_text('<document type="com.apple.InterfaceBuilder3.CocoaTouch.Storyboard.XIB" version="3.0" toolsVersion="24500" launchScreen="YES" initialViewController="original-controller"><device id="retina6_12" orientation="portrait" appearance="light"/><dependencies><deployment identifier="iOS"/></dependencies><scenes><scene sceneID="original-scene"><objects><viewController id="original-controller" sceneMemberID="viewController"><imageView key="view" id="old-view" image="Splash"/></viewController></objects></scene></scenes><resources><image name="Splash" width="100" height="100"/></resources></document>')
            GEN.ios(root)
            # A second generation also supports the new plain view root.
            GEN.ios(root)
            xml = ET.parse(launch).getroot()
            self.assertEqual(xml.get("launchScreen"), "YES")
            self.assertEqual(xml.get("toolsVersion"), "24500")
            self.assertEqual(xml.get("initialViewController"), "original-controller")
            self.assertEqual(xml.find(".//viewController").get("id"), "original-controller")
            self.assertIsNotNone(xml.find("device"))
            self.assertEqual(xml.find(".//imageView").get("image"), "AdminervaLaunchMark")
            constraints = {n.get("firstAttribute") for n in xml.findall(".//constraint")}
            self.assertEqual(constraints, {"width", "height", "centerX", "centerY"})
            asset = app / "Assets.xcassets/AdminervaLaunchMark.imageset"
            manifest = json.loads((asset / "Contents.json").read_text())
            self.assertEqual(len(manifest["images"]), 3)
            for entry in manifest["images"]:
                scale = int(entry["scale"][0])
                with Image.open(asset / entry["filename"]) as mark:
                    self.assertEqual(mark.size, (120*scale, 120*scale))

if __name__ == "__main__":
    unittest.main()

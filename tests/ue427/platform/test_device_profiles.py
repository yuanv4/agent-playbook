import sys
import tempfile
import unittest
from pathlib import Path


sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "tools/ue427/scripts/platform"))
from device_profiles import inherited, merge_array, merge_entries, read_sections, select_android, select_ios


class DeviceProfilesTest(unittest.TestCase):
    def test_layer_merge_and_inheritance(self):
        with tempfile.TemporaryDirectory() as directory:
            base, local = (Path(directory) / name for name in ("base.ini", "local.ini"))
            base.write_text("""[Parent DeviceProfile]
+CVars=r.Scale=1
+CVars=r.Shadow=0
[Child DeviceProfile]
BaseProfileName=Parent
+CVars=r.Scale=0.5
+CVars=r.Temporary=1
[DeviceProfiles]
DeviceProfileNameAndTypes=Parent,Android
""", encoding="utf-8-sig")
            local.write_text("""[child deviceprofile]
-CVars=r.Temporary=1
+CVars=r.Scale=0.8
[DeviceProfiles]
!DeviceProfileNameAndTypes=ClearArray
+DeviceProfileNameAndTypes=Child,Android
""", encoding="utf-8")
            sections = read_sections(base, local)
        self.assertEqual(inherited("Child", sections), (["Child", "Parent"], {"r.Scale": "0.8", "r.Shadow": "0"}))
        self.assertEqual(merge_array(sections["deviceprofiles"], "DeviceProfileNameAndTypes"), ["Child,Android"])
        with self.assertRaisesRegex(ValueError, "Missing profile"):
            inherited("Unknown", sections)
        sections["parent deviceprofile"].append(("BaseProfileName", "CHILD"))
        with self.assertRaisesRegex(ValueError, "Profile cycle"):
            inherited("Child", sections)

    def test_ios_order_and_fallback(self):
        entries = [("iPad", "Base"), ("-iPad", "Base"), ("+^iPad7,1$", "A"),
                   ("+iPad", "B"), (".iPad", "B"), ("iPad", "C"), ("-iPad", "B")]
        mappings = merge_entries(entries)
        self.assertEqual(select_ios(mappings, "iPad7,1"), "A")
        self.assertEqual(select_ios(mappings, "iPad7,10"), "C")
        self.assertEqual(select_ios(mappings, "iPhone12,1"), "IOS")

    def test_android_order_previous_capture_and_unsupported_input(self):
        rule = r'(Profile="Vulkan",Match=((SourceType=SRC_GpuFamily, CompareType=CMP_Regex, MatchString="^GPU\\(1\\)$"), (SourceType=SRC_AndroidVersion,CompareType=CMP_Regex,MatchString="^([0-9]+).*"),(SourceType=SRC_PreviousRegexMatch,CompareType=CMP_GreaterEqual,MatchString="10"),(SourceType=SRC_VulkanAvailable,CompareType=CMP_Equal,MatchString="true")))'
        self.assertEqual(select_android([rule], "GPU(1)", "10.1", True), "Vulkan")
        self.assertEqual(select_android([rule], "GPU(1)", "9.1", True), "Android_Default")
        self.assertEqual(select_android([rule], "GPU(1)", "10.1", False), "Android_Default")
        with self.assertRaisesRegex(ValueError, "Unsupported Android match source"):
            select_android([rule.replace("SRC_GpuFamily", "SRC_DeviceMake")], "GPU(1)", 10, True)
        with self.assertRaisesRegex(ValueError, "Invalid match items"):
            select_android([rule.replace(", (SourceType=SRC_AndroidVersion", ", invalid (SourceType=SRC_AndroidVersion")], "GPU(1)", 10, True)

import importlib.util
from pathlib import Path
import shutil
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import wave


MODULE = Path(__file__).resolve().parents[3] / 'tools/ue427/scripts/audio/soundwave.py'
SPEC = importlib.util.spec_from_file_location('soundwave', MODULE)
soundwave = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(soundwave)


class Task:
    def set_editor_property(self, field, value):
        setattr(self, field, value)

    def get_editor_property(self, field):
        return getattr(self, field)


class SoundWave:
    def __init__(self, path):
        self.path = path

    def get_path_name(self):
        return self.path


class SoundWaveTest(unittest.TestCase):
    package = '/Game/Audio/SW_Example'

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.source = Path(temporary.name) / 'input.wav'
        self.export = Path(temporary.name) / 'output.wav'
        self.write_wav(self.source, b'\x01\x00')
        self.expected = SoundWave(self.package + '.SW_Example')

    @staticmethod
    def write_wav(path, frame):
        with wave.open(str(path), 'wb') as stream:
            stream.setparams((1, 2, 48000, 0, 'NONE', 'not compressed'))
            stream.writeframes(frame)

    def editor(self, import_result, existing=None):
        def import_tasks(tasks):
            self.task, = tasks
            self.task.imported_object_paths = [sound.get_path_name() for sound in import_result]

        def load_asset(path):
            return next((sound for sound in import_result if sound.get_path_name() == path), existing)

        def export_wav(task):
            shutil.copyfile(self.source, task.filename)
            return True

        return SimpleNamespace(
            AssetImportTask=Task, AssetExportTask=Task, SoundWave=SoundWave, SoundExporterWAV=object,
            AssetToolsHelpers=SimpleNamespace(get_asset_tools=lambda: SimpleNamespace(import_asset_tasks=import_tasks)),
            EditorAssetLibrary=SimpleNamespace(does_asset_exist=lambda path: existing is not None,
                                                load_asset=load_asset),
            Exporter=SimpleNamespace(run_asset_export_task=export_wav),
        )

    def test_import_uses_requested_path_and_keeps_package_unsaved(self):
        with patch.dict(sys.modules, unreal=self.editor([self.expected])):
            actual = soundwave.import_soundwave(self.source, self.package)
        self.assertIs(actual, self.expected)
        self.assertEqual((self.task.destination_path, self.task.destination_name), ('/Game/Audio', 'SW_Example'))
        self.assertFalse(self.task.replace_existing)
        self.assertFalse(self.task.save)

    def test_import_rejects_existing_without_opt_in_and_failed_reimport(self):
        with patch.dict(sys.modules, unreal=self.editor([], existing=self.expected)):
            with self.assertRaises(FileExistsError):
                soundwave.import_soundwave(self.source, self.package)
            with self.assertRaises(RuntimeError):
                soundwave.import_soundwave(self.source, self.package, replace_existing=True)
        self.assertTrue(self.task.replace_existing)

    def test_export_refuses_overwrite_and_pcm_check_rejects_changed_samples(self):
        with patch.dict(sys.modules, unreal=self.editor([])):
            soundwave.export_soundwave(self.expected, self.export)
            with self.assertRaises(FileExistsError):
                soundwave.export_soundwave(self.expected, self.export)
        self.assertEqual(soundwave.verify_wav_pcm(self.source, self.export).nchannels, 1)
        self.write_wav(self.export, b'\x02\x00')
        with self.assertRaises(ValueError):
            soundwave.verify_wav_pcm(self.source, self.export)

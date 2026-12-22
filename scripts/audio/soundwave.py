"""UE4.27 Editor Python helpers for PCM WAV and SoundWave assets."""

from pathlib import Path
import wave


def import_soundwave(source, package_path, *, replace_existing=False):
    """Import one WAV and return the actual imported SoundWave, without saving it."""
    import unreal

    source = Path(source)
    if source.suffix.lower() != '.wav' or not source.is_file():
        raise ValueError('Expected a WAV file: {}'.format(source))
    destination, name = package_path.rsplit('/', 1)
    object_path = '{}.{}'.format(package_path, name)
    editor = unreal.EditorAssetLibrary
    if editor.does_asset_exist(package_path):
        if not replace_existing:
            raise FileExistsError(package_path)
        existing = editor.load_asset(package_path)
        if not isinstance(existing, unreal.SoundWave) or existing.get_path_name() != object_path:
            raise TypeError('Expected an existing SoundWave at {}'.format(object_path))

    task = unreal.AssetImportTask()
    for field, value in dict(filename=str(source.resolve()), destination_path=destination,
                             destination_name=name, automated=True,
                             replace_existing=replace_existing, save=False).items():
        task.set_editor_property(field, value)
    unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])
    if list(task.get_editor_property('imported_object_paths')) != [object_path]:
        raise RuntimeError('Import did not produce exactly one SoundWave at {}'.format(object_path))
    sound = editor.load_asset(object_path)
    if not isinstance(sound, unreal.SoundWave) or sound.get_path_name() != object_path:
        raise RuntimeError('Could not read the imported SoundWave at {}'.format(object_path))
    return sound


def export_soundwave(sound, target):
    """Export one SoundWave to a new WAV file without saving the asset."""
    import unreal

    target = Path(target)
    if target.exists():
        raise FileExistsError(str(target))
    if not isinstance(sound, unreal.SoundWave):
        raise TypeError('Expected a SoundWave')
    task = unreal.AssetExportTask()
    for field, value in dict(object=sound, filename=str(target.resolve()), automated=True,
                             prompt=False, exporter=unreal.SoundExporterWAV()).items():
        task.set_editor_property(field, value)
    if not unreal.Exporter.run_asset_export_task(task) or not target.is_file():
        raise RuntimeError('SoundWave export failed: {}'.format(target))


def verify_wav_pcm(source, actual):
    """Compare WAV parameters and PCM bytes, then return the expected WAV parameters."""
    with wave.open(str(source), 'rb') as expected, wave.open(str(actual), 'rb') as exported:
        params = expected.getparams()
        if (params != exported.getparams()
                or expected.readframes(params.nframes) != exported.readframes(params.nframes)):
            raise ValueError('Exported PCM differs: {} vs {}'.format(source, actual))
    return params

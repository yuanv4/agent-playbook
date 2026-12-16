# UE4.27 SoundWave authoring

Use [soundwave.py](soundwave.py) from UE4.27 Editor Python with Python Editor Script Plugin and Editor Scripting Utilities enabled. Add this directory to the script's Python import path. The module can also be copied into a project's own script directory for an independent editor workflow.

- `import_soundwave(source, package_path, replace_existing=False)` imports one WAV to an explicit package such as `/Game/Audio/SW_Example`. It checks that the import returns the requested SoundWave and leaves the package unsaved. The caller owns PIE and dirty-package checks, configuration of the imported asset, and saving.
- `export_soundwave(sound, target)` exports to a new WAV path in an existing directory. It leaves the asset unsaved.
- `verify_wav_pcm(source, actual)` compares format parameters and PCM bytes. RIFF container metadata can differ.

With a compatible bridge, `ue427_python` can execute the project-specific caller. The helper has no bridge or DSH dependency and uses no project asset names. For offline tests, see the [source checkout instructions](../../../docs/workflows/ue427-toolkit.md#源码仓库回归).

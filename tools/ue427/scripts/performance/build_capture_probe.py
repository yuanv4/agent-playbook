"""Build one UE4.27 Windows capture probe from trusted UBT response files."""

import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


PROBE_MODULES = {
    "capture_query": ("Core",),
    "engine_state": ("Core", "Engine"),
    "frame_capture": ("Core",),
}


def build_probe(engine_root, compile_response, link_response, probe):
    modules = PROBE_MODULES[probe]
    engine_root = engine_root.resolve(strict=True)
    compile_lines = compile_response.read_text(encoding="utf-8-sig").splitlines()
    link_lines = link_response.read_text(encoding="utf-8-sig").splitlines()
    source = Path(__file__).with_name("native_" + probe + ".cpp").resolve(strict=True)
    compiler_include = next((line[3:].strip().strip('"') for line in compile_lines
                             if line.startswith("/I ") and "MSVC" in line.upper()
                             and Path(line[3:].strip().strip('"')).name.lower() == "include"), None)
    if compiler_include is None:
        raise ValueError("Compile response is missing the MSVC include directory")
    tools = Path(compiler_include).parent / "bin/Hostx64/x64"
    compiler, linker = tools / "cl.exe", tools / "link.exe"
    libraries = [engine_root / "Engine/Intermediate/Build/Win64/UE4Editor/Development"
                 / module / ("UE4Editor-" + module + ".lib") for module in modules]
    for path in [compiler, linker, *libraries]:
        if not path.is_file():
            raise FileNotFoundError("Missing native build input: " + str(path))
    if any(line.lstrip().startswith('@') or line.lower().strip() == '/link' for line in compile_lines):
        raise ValueError("Nested compile responses and /link are unsupported")
    flags = [line for line in compile_lines
             if not line.startswith(('"', '/Fo', '/Fd', '/Fe', '/Fa', '/Fp', '/Yu', '/sourceDependencies'))
             and not (line.startswith('/FI') and 'SharedPCH' in line)]
    env = {name: value for name, value in os.environ.items() if name.upper() not in ('CL', '_CL_', 'LINK', '_LINK_')}
    output = Path(tempfile.mkdtemp(prefix="ue427-capture-probe-"))
    try:
        compile_flags = flags + ['"{}"'.format(source), '/Fo"{}"'.format(output / "query.obj"),
                                 '/Fd"{}"'.format(output / "query.pdb")]
        link_flags = [line for line in link_lines if line.startswith("/LIBPATH:")]
        link_flags += ["/NOLOGO", "/DLL", "/MACHINE:x64", '/OUT:"{}"'.format(output / "query.dll"),
                       '/IMPLIB:"{}"'.format(output / "query.lib"), '"{}"'.format(output / "query.obj")]
        link_flags += ['"{}"'.format(library) for library in libraries]
        (output / "compile.response").write_text("\n".join(compile_flags), encoding="utf-8")
        (output / "link.response").write_text("\n".join(link_flags), encoding="utf-8")
        subprocess.run([str(compiler), "@" + str(output / "compile.response")],
                       cwd=str(engine_root / "Engine/Source"), env=env, check=True)
        subprocess.run([str(linker), "@" + str(output / "link.response")], cwd=str(output), env=env, check=True)
        return (output / "query.dll").resolve(strict=True)
    except BaseException:
        shutil.rmtree(str(output))
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("probe", choices=[name for name in PROBE_MODULES
                                         if Path(__file__).with_name("native_" + name + ".cpp").is_file()])
    parser.add_argument("--engine-root", type=Path, required=True)
    parser.add_argument("--compile-response", type=Path, required=True)
    parser.add_argument("--link-response", type=Path, required=True)
    args = parser.parse_args()
    path = build_probe(args.engine_root, args.compile_response, args.link_response, args.probe)
    print("Capture probe DLL: {}".format(path))
    print("Keep this directory until the DLL unloads, then remove it.")


if __name__ == "__main__":
    main()

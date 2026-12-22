"""Own one UE4.27 Windows Standalone game process and its Python remote session."""
import ast
import importlib.util
import hashlib
import json
import os
import subprocess
import tempfile
import time
import types
import uuid
from pathlib import Path


class CaptureError(RuntimeError):
    pass


def normalized(path):
    return os.path.normcase(os.path.realpath(os.path.abspath(str(path))))


class StandaloneSession:
    def __init__(self, engine, project, output, width=1280, height=720, *, map_path,
                 session_prefix='UE427Standalone-'):
        self.engine = Path(engine).resolve()
        self.project = Path(project).resolve()
        self.output = Path(output).resolve()
        self.width, self.height = width, height
        self.map_path = map_path
        self.session_prefix = session_prefix
        self.world_path = map_path + '.' + map_path.rsplit('/', 1)[-1]
        self.process = None
        self.client = None
        self.temporary = None
        self.connected = False
        self.node = None
        self.args = []
        self.log = self.output / 'game.log'

    def start(self, timeout=90):
        if self.log.exists():
            raise CaptureError('Standalone log already exists: ' + str(self.log))
        module = self.engine / 'Engine/Plugins/Experimental/PythonScriptPlugin/Content/Python/remote_execution.py'
        spec = importlib.util.spec_from_file_location('standalone_remote', str(module))
        self.remote = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.remote)
        self.remote._json = types.SimpleNamespace(dumps=json.dumps, loads=lambda value, **kwargs: json.loads(value))
        config = self.remote.RemoteExecutionConfig()
        config.multicast_bind_address = '127.0.0.1'
        self.client = self.remote.RemoteExecution(config)
        self.client.start()
        time.sleep(5.5)
        self.nodes_before = {node['node_id'] for node in self.client.remote_nodes}
        self.temporary = tempfile.TemporaryDirectory(prefix='ue427-standalone-')
        settings = ('[/Script/Engine.GameUserSettings]\nResolutionSizeX={}\nResolutionSizeY={}\n'
                    'LastUserConfirmedResolutionSizeX={}\nLastUserConfirmedResolutionSizeY={}\n'
                    'FullscreenMode=2\nLastConfirmedFullscreenMode=2\nbUseVSync=False\n'
                    'bUseDynamicResolution=False\nFrameRateLimit=0.000000\nVersion=5\n'
                    '[ScalabilityGroups]\nsg.ResolutionQuality=100\nsg.ViewDistanceQuality=3\n'
                    'sg.AntiAliasingQuality=3\nsg.ShadowQuality=3\nsg.PostProcessQuality=3\n'
                    'sg.TextureQuality=3\nsg.EffectsQuality=3\nsg.FoliageQuality=3\n').format(
                        self.width, self.height, self.width, self.height).encode('utf-8')
        settings_path = Path(self.temporary.name) / 'GameUserSettings.ini'
        settings_path.write_bytes(settings)
        evidence = self.output / 'launch-game-user-settings.ini'
        with evidence.open('xb') as stream:
            stream.write(settings)
        self.configuration = {'runtime_path': str(settings_path), 'snapshot': str(evidence),
                              'sha256': hashlib.sha256(settings).hexdigest()}
        self.args = [str(self.engine / 'Engine/Binaries/Win64/UE4Editor.exe'), str(self.project), self.map_path,
                     '-game', '-windowed', '-ResX=' + str(self.width), '-ResY=' + str(self.height),
                     '-nosplash', '-Multiprocess', '-forcepassthrough',
                     '-ini:Engine:[/Script/Engine.Engine]:bSmoothFrameRate=False',
                     '-SessionName=' + self.session_prefix + uuid.uuid4().hex,
                     '-abslog=' + str(self.log),
                     'GameUserSettingsINI=' + str(Path(self.temporary.name) / 'GameUserSettings.ini'),
                     '-ExecCmds=t.IdleWhenNotForeground 0,t.MaxFPS 0,r.VSync 0,r.DynamicRes.OperationMode 0,r.ScreenPercentage 100']
        self.process = subprocess.Popen(self.args, cwd=str(self.project.parent),
                                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        deadline = time.monotonic() + timeout
        project_root = normalized(self.project.parent)
        rejected = set()
        while time.monotonic() < deadline:
            self.check_process()
            nodes = [node for node in self.client.remote_nodes
                      if node['node_id'] not in self.nodes_before | rejected
                     and node.get('project_root') and normalized(node['project_root']) == project_root]
            for node in nodes:
                self.client.open_command_connection(node['node_id'])
                self.client._command_connection._command_channel_socket.settimeout(30)
                identity = self.value("__import__('json').dumps({'pid':__import__('os').getpid(),'is_editor':unreal.is_editor()})")
                if identity['pid'] != self.process.pid or identity['is_editor']:
                    rejected.add(node['node_id'])
                    self.client.close_command_connection()
                    continue
                self.connected = True
                self.node = node
                self.execute('_ue427_standalone_world = unreal.find_object(None, {!r})'.format(self.world_path))
                observed = self.inspect()
                if observed['world'] != self.world_path:
                    raise CaptureError('Standalone map is not resident: ' + repr(observed))
                return observed
            time.sleep(.25)
        raise CaptureError('No remote node matched owned Standalone PID')

    def check_process(self):
        if self.process.poll() is not None:
            raise CaptureError('Standalone exited with code ' + str(self.process.returncode))

    def execute(self, script):
        return self.client.run_command(script, raise_on_failure=True).get('output', [])

    def value(self, expression):
        result = self.client.run_command(expression, exec_mode=self.remote.MODE_EVAL_STATEMENT,
                                         raise_on_failure=True)
        return json.loads(ast.literal_eval(result['result']))

    def console(self, command):
        return self.execute('unreal.SystemLibrary.execute_console_command(_ue427_standalone_world, {!r})'.format(command))

    def inspect(self):
        return self.value("__import__('json').dumps({'pid':__import__('os').getpid(),'is_editor':unreal.is_editor(),"
                          "'world':_ue427_standalone_world.get_path_name() if _ue427_standalone_world else None})")

    def close(self):
        result = {'errors': []}
        try:
            if self.process is not None and self.process.poll() is None:
                if self.connected:
                    try:
                        self.console('quit')
                        result['quit_requested'] = True
                    except Exception as error:
                        result['errors'].append('quit: ' + str(error))
                try:
                    self.process.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    self.process.terminate()
                    result['terminated'] = True
                    try:
                        self.process.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        self.process.kill()
                        self.process.wait(timeout=10)
                        result['killed'] = True
        finally:
            try:
                if self.client is not None:
                    self.client.stop()
                    self.connected = False
            finally:
                if self.temporary is not None:
                    self.temporary.cleanup()
        result['returncode'] = self.process.returncode if self.process is not None else None
        return result

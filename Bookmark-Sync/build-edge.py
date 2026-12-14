#!/usr/bin/env python3
"""Build Edge from the canonical published userscript and native source template."""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parent


def build(output: Path) -> tuple[Path, str]:
    script = (ROOT / 'Bookmark-Sync.user.js').read_bytes()
    text = script.decode('utf-8')
    matches = re.findall(r'^//\s*@version\s+(\d+\.\d+\.\d+(?:\.\d+)?)\s*$', text, re.M)
    if len(matches) != 1 or any(int(x) > 65535 for x in matches[0].split('.')):
        raise ValueError('Expected one numeric extension-compatible @version')
    version = matches[0]
    if 'const nativePage = location.protocol' not in text or '/manager/index.html' not in text:
        raise ValueError('Canonical script no longer supports the Edge extension manager')
    native = ROOT / 'edge'
    if native.is_dir():
        files = {p.relative_to(native).as_posix(): p.read_text(encoding='utf-8') for p in sorted(native.rglob('*')) if p.is_file()}
    else:
        bundle = json.loads((ROOT / 'edge-template.json').read_text(encoding='utf-8'))
        if bundle.get('format') != 1 or not isinstance(bundle.get('files'), dict):
            raise ValueError('Invalid native source template')
        files = bundle['files']
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='bookmark-sync-edge-') as temp:
        stage = Path(temp)
        for name, body in files.items():
            path = PurePosixPath(name)
            if path.is_absolute() or '..' in path.parts or '\\' in name or not path.parts or not isinstance(body, str):
                raise ValueError(f'Unsafe template entry: {name}')
            if name == 'manager/unified.js':
                raise ValueError('The manager must come from the canonical userscript')
            target = stage.joinpath(*path.parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(body, encoding='utf-8', newline='\n')
        manager = stage / 'manager/unified.js'
        manager.parent.mkdir(parents=True, exist_ok=True)
        manager.write_bytes(script)
        mf = stage / 'manifest.json'
        manifest = json.loads(mf.read_text(encoding='utf-8'))
        manifest.update(name='Bookmark Sync', version=version)
        manifest['action']['default_title'] = 'Bookmark Sync'
        if manifest.get('manifest_version') != 3 or 'bookmarks' not in manifest.get('permissions', []):
            raise ValueError('Invalid Edge manifest or missing bookmarks permission')
        for key in [manifest['background']['service_worker'], manifest['action']['default_popup'], manifest['options_page'], 'manager/index.html']:
            if not (stage / key).is_file():
                raise ValueError(f'Missing extension entrypoint: {key}')
        mf.write_text(json.dumps(manifest, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
        if not shutil.which('node'):
            raise RuntimeError('Node.js is required to validate JavaScript')
        for file in sorted(stage.rglob('*.js')) + sorted(stage.rglob('*.mjs')):
            subprocess.run(['node', '--check', str(file)], check=True)
        assert manager.read_bytes() == script
        readme = stage / 'INSTALL.txt'
        readme.write_text(f'''Bookmark Sync Edge {version}\n\n解压到固定目录，在 edge://extensions 开启开发人员模式并加载包含 manifest.json 的目录。\n升级时覆盖原目录文件并点击扩展卡片“重新加载”，不要先卸载旧扩展；保持原目录与扩展 ID。\n首次使用前导出备份 Edge 原生书签。先在扩展设置中填写私有 GitHub 仓库及 Contents 读写 Token，再在弹窗输入同步密码解锁。\n管理器使用同一份 Stay 用户脚本，但原生书签后台与管理器仍分别通过云端同步。管理器修改上传后可在扩展弹窗点击立即同步。\nWindows iCloud 桥接是可选组件，尚未真机验证；百度网盘及 iOS iCloud 仅支持加密文件手动传输。\n本包为解压加载扩展，不是商店签名 CRX，不支持静默自动安装更新。\n''', encoding='utf-8')
        archive = output / f'Bookmark-Sync-Edge-v{version}.zip'
        temp_archive = archive.with_suffix('.tmp')
        with zipfile.ZipFile(temp_archive, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as z:
            for file in sorted(stage.rglob('*')):
                if file.is_file():
                    z.write(file, file.relative_to(stage).as_posix())
        with zipfile.ZipFile(temp_archive) as z:
            if z.testzip() is not None or z.read('manager/unified.js') != script:
                raise ValueError('ZIP validation failed')
            if json.loads(z.read('manifest.json'))['version'] != version:
                raise ValueError('ZIP version mismatch')
        temp_archive.replace(archive)
    checksum = hashlib.sha256(archive.read_bytes()).hexdigest()
    (output / (archive.name + '.sha256')).write_text(f'{checksum}  {archive.name}\n', encoding='ascii')
    print(f'Built {archive} (version {version})\nSHA-256: {checksum}')
    return archive, version


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, default=ROOT / 'dist')
    args = parser.parse_args()
    build(args.output.resolve())

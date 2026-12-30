import base64
import json
import os
from pathlib import Path
from zipfile import ZipFile

top = '.'
out = 'build'

# Keeps the stack shallow. An app has only 2 KB of it on Pebble 2 Duo, and merged functions hold all
# of their variables at once.
STACK_FLAGS = ['-fno-inline-functions-called-once', '-fno-inline-small-functions',
               '-fconserve-stack']
# The SDK already turns most warnings into errors, but not these.
WARNING_FLAGS = ['-Wshadow', '-Werror=unused-function', '-Werror=unused-variable',
                 '-Werror=unused-value']


def options(ctx):
    ctx.load('pebble_sdk')


def configure(ctx):
    ctx.load('pebble_sdk')


def build(ctx):
    ctx.load('pebble_sdk')

    profiling = os.environ.get('DOTS_PROFILE') == '1'
    cflags = STACK_FLAGS + WARNING_FLAGS
    if profiling:
        cflags.append('-DDOTS_PROFILE')

    binaries = []
    cached_env = ctx.env
    for platform in ctx.env.TARGET_PLATFORMS:
        ctx.env = ctx.all_envs[platform]
        ctx.set_group(ctx.env.PLATFORM_NAME)
        ctx.env.append_value('CFLAGS', cflags)
        app_elf = '{}/pebble-app.elf'.format(ctx.env.BUILD_DIR)
        ctx.pbl_build(source=ctx.path.ant_glob('src/c/**/*.c'), target=app_elf, bin_type='app')
        binaries.append({'platform': platform, 'app_elf': app_elf})
    ctx.env = cached_env

    ctx.set_group('bundle')
    settings = Path('src/pkjs/settings.html').read_text(encoding='utf-8')
    wasm = Path('resources/opus/opus.wasm').read_bytes()
    js = ctx.path.ant_glob(['src/pkjs/**/*.js', 'src/pkjs/**/*.json', 'src/common/**/*.js'])
    js += [
        js_module(ctx, 'dots-settings', settings),
        js_module(ctx, 'dots-profiling', profiling),
        js_module(ctx, 'dots-opus', base64.b64encode(wasm).decode('ascii')),
    ]
    ctx.pbl_bundle(binaries=binaries, js=js, js_entry_file='src/pkjs/index.js')
    ctx.add_post_fun(finish_bundle)


def js_module(ctx, name, value):
    node = ctx.bldnode.make_node('js/{}.js'.format(name))
    node.parent.mkdir()
    node.write('module.exports = ' + json.dumps(value) + ';')
    return node


def finish_bundle(ctx):
    # SDK source maps embed local paths and a second copy of the decoder.
    license_name = 'LICENSE-libopus.txt'
    bundle = Path(ctx.bldnode.abspath()) / ctx.env.BUNDLE_NAME
    temporary = bundle.with_suffix('.tmp')
    with ZipFile(bundle) as source, ZipFile(temporary, 'w') as target:
        for entry in source.infolist():
            if entry.filename == license_name:
                continue  # A previous incremental build may have added it already.
            data = source.read(entry)
            if entry.filename == 'pebble-js-app.js.map':
                mapping = json.loads(data)
                mapping.pop('sourcesContent', None)
                data = json.dumps(mapping, separators=(',', ':'))
            target.writestr(entry, data)
        target.write('resources/opus/LICENSE', license_name)
    temporary.replace(bundle)

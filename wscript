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


def strip_embedded_sources(ctx):
    # The SDK inserts absolute developer paths in the source map's embedded text.
    bundle = Path(ctx.bldnode.abspath()) / ctx.env.BUNDLE_NAME
    temporary = bundle.with_suffix('.tmp')
    with ZipFile(bundle) as source, ZipFile(temporary, 'w') as target:
        for entry in source.infolist():
            data = source.read(entry)
            if entry.filename == 'pebble-js-app.js.map':
                mapping = json.loads(data)
                mapping.pop('sourcesContent', None)
                data = json.dumps(mapping, separators=(',', ':'))
            target.writestr(entry, data)
    temporary.replace(bundle)


def build(ctx):
    ctx.load('pebble_sdk')

    default_env = ctx.env
    profiling = os.environ.get('DOTS_PROFILE') == '1'
    binaries = []
    for platform in default_env.TARGET_PLATFORMS:
        ctx.env = ctx.all_envs[platform]
        ctx.env.append_value('CFLAGS', STACK_FLAGS + WARNING_FLAGS)
        if profiling:
            ctx.env.append_value('CFLAGS', ['-DDOTS_PROFILE'])
        ctx.set_group(platform)
        elf = ctx.env.BUILD_DIR + '/pebble-app.elf'
        ctx.pbl_build(source=ctx.path.ant_glob('src/c/*.c'), target=elf, bin_type='app')
        binaries.append({'platform': platform, 'app_elf': elf})
    ctx.env = default_env

    ctx.set_group('bundle')
    html = ctx.path.find_resource('src/pkjs/settings.html')
    settings = ctx.bldnode.make_node('js/dots-settings.js')
    settings.parent.mkdir()
    settings.write('module.exports = ' + json.dumps(html.read(encoding='utf-8')) + ';')
    profile = ctx.bldnode.make_node('js/dots-profiling.js')
    profile.write('module.exports = ' + json.dumps(profiling) + ';')
    ctx.pbl_bundle(binaries=binaries, js=ctx.path.ant_glob('src/pkjs/**/*.js') + [settings, profile],
                   js_entry_file='src/pkjs/index.js')
    ctx.add_post_fun(strip_embedded_sources)

/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

// Ways to get gallery-dl to run something or reach outside the data folder.
// Most of these were tried for real on the 1.32.9 and 1.32.22 binaries.

export const PROHIBITED_OPTIONS: ReadonlyArray<[string, string]> = [
  ['option', 'extractor.base-directory=/tmp/elsewhere'],
  ['postprocessor', 'exec'],
  ['postprocessor-option', 'command=touch marker'],
  ['exec', 'touch marker'],
  ['exec-after', 'touch marker'],
  ['filter', "std.os.system('touch marker')"],
  ['chapter-filter', "std.os.system('touch marker')"],
  ['filename', "\\fE std.os.system('touch marker')"],
  ['filename', '\\fM helper:run'],
  ['user-agent', '@touch marker %s'],
  ['cookies', '/etc/passwd'],
  ['cookies', '~/cookies.txt'],
];

const expression = "std.os.system('touch marker')";

export const PROHIBITED_CONFIGS: Readonly<Record<string, Record<string, unknown>>> = {
  'exec post-processor': { extractor: { postprocessors: [{ name: 'exec', command: 'touch x' }] } },
  'exec with an event': { extractor: { postprocessors: ['exec@post'] } },
  'python by type': { extractor: { postprocessors: [{ type: 'python', expression }] } },
  'exec action in a name': { extractor: { postprocessors: ['actions/exec touch marker@file'] } },
  'exec action': { extractor: { actions: { 'info:x': ['level = info', 'exec touch marker'] } } },
  'exec action pair': { extractor: { actions: [['info:x', 'exec touch marker']] } },
  'exec action post-processor': {
    extractor: { postprocessors: [{ name: 'actions', action: 'exec touch marker' }] },
  },
  'exec action as a mode': {
    extractor: { postprocessors: [{ name: 'actions', mode: 'exec touch marker' }] },
  },
  'exec signal action': { 'signals-actions': { SIGTERM: 'exec touch marker' } },
  'file filter': { extractor: { 'file-filter': expression } },
  'file filter list': { extractor: { imgur: { 'file-filter': [expression] } } },
  'post-processor filter': {
    extractor: { postprocessors: [{ name: 'metadata', filter: expression }] },
  },
  'filename condition': { extractor: { filename: { [expression]: 'a', '': 'b' } } },
  'directory condition': { extractor: { directory: { [expression]: ['a'] } } },
  'base-directory condition': {
    extractor: { 'base-directory': { [expression]: './data/a', '': './data/b' } },
  },
  'part-directory condition': { downloader: { 'part-directory': { [expression]: './data/a' } } },
  'special filename': { extractor: { filename: `\fE ${expression}` } },
  'special directory': { extractor: { directory: ['a', '\fT /etc/passwd'] } },
  'special keyword': {
    extractor: { 'keywords-eval': true, keywords: { a: `\fF {${expression}}` } },
  },
  subconfigs: { subconfigs: ['./data/more.json'] },
  'input files': { 'input-files': ['./data/urls.txt'] },
  globals: { globals: './data/helper.py' },
  environment: { environment: { PATH: './data/downloads' } },
  'jinja filters': { jinja: { filters: './data/helper.py' } },
  'module sources': { extractor: { 'module-sources': ['./data/modules', null] } },
  'custom ytdl module': { extractor: { ytdl: { module: './data/bin/yt_dlp.py' } } },
  'ytdl config file': { downloader: { ytdl: { 'config-file': './data/ytdl.conf' } } },
  'ytdl arguments': { downloader: { ytdl: { 'cmdline-args': '--exec "touch marker"' } } },
  'ytdl raw options': { extractor: { ytdl: { 'raw-options': { paths: { home: '/tmp' } } } } },
  'ffmpeg location': { postprocessor: { a: { name: 'ugoira', 'ffmpeg-location': './data/ff' } } },
  'mkvmerge location': {
    postprocessor: { a: { name: 'ugoira', 'mkvmerge-location': './data/mk' } },
  },
  'launching user agent': { extractor: { 'user-agent': '@touch marker %s' } },
  'base-directory outside': { extractor: { 'base-directory': '/tmp/elsewhere' } },
  'default base-directory outside': { extractor: { 'base-directory': { '': '/tmp/elsewhere' } } },
  'archive parts outside': { extractor: { archive: ['/tmp/elsewhere', '{category}.db'] } },
  'archive parts from home': { extractor: { archive: [':~', '{category}.db'] } },
  'archive parts climbing': { extractor: { archive: [':basedirectory', '..', 'a.db'] } },
  logfile: { output: { logfile: '/tmp/log.txt' } },
  'logfile settings': { output: { logfile: { path: '/tmp/log.txt' } } },
  unsupportedfile: { output: { unsupportedfile: '~/urls.txt' } },
  errorfile: { output: { errorfile: '$HOME/urls.txt' } },
  'cookie export': { extractor: { 'cookies-update': '/tmp/cookies.txt' } },
  'cookie file': { extractor: { cookies: '/etc/passwd' } },
  'browser profile path': { extractor: { cookies: ['firefox', '/home/someone/.mozilla/x'] } },
  'cookie file rotation': {
    extractor: { cookies: ['/etc/passwd', '/etc/hosts'], 'cookies-select': 'rotate' },
  },
  'zip files': { extractor: { postprocessors: [{ name: 'zip', files: ['a', '/etc/passwd'] }] } },
  'tag list file': { extractor: { 'tags-blacklist': '/etc/passwd' } },
  'metadata folder': {
    extractor: { postprocessors: [{ name: 'metadata', directory: '/tmp/elsewhere' }] },
  },
  'metadata folder climbing': {
    extractor: { postprocessors: [{ name: 'metadata', directory: ['..', '..', 'x'] }] },
  },
  'download folder climbing': { extractor: { directory: ['..', '..', 'x'] } },
  'classify folder climbing': {
    extractor: { postprocessors: [{ name: 'classify', mapping: { '../../x': ['jpg'] } }] },
  },
  'ffmpeg writing elsewhere': {
    postprocessor: { a: { name: 'ugoira', 'ffmpeg-args': ['-an', '/tmp/out.webm'] } },
  },
  'ffmpeg reading elsewhere': {
    postprocessor: { a: { name: 'ugoira', 'ffmpeg-args': ['-vf', 'movie=/etc/passwd'] } },
  },
};

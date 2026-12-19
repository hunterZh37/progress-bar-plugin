"""Tests for finding codex and claude from a short PATH. Runs the exact FIND_BIN_SH text from hooks/findbin.ts in
/bin/sh, against a fake home folder, with the short PATH a session started from the Dock or an IDE gets.

python3 tests/findbin_test.py
"""
import json, os, re, shutil, subprocess, tempfile, time, unittest

SRC = open(os.path.join(os.path.dirname(__file__), '..', 'hooks', 'findbin.ts'), encoding='utf-8').read()
SH = re.search(r'FIND_BIN_SH = String\.raw`(.*)`', SRC, re.S).group(1)
SHORT = '/usr/bin:/bin:/usr/sbin:/sbin'


def put(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w') as f:
        f.write(text)
    os.chmod(path, 0o755)
    return path


def read(path):
    with open(path) as f:
        return f.read()


def node_codex(path):
    """An npm-style codex: a node script, so `env node` must find a node."""
    return put(path, '#!/usr/bin/env node\nconsole.log("codex")\n')


def fake_node(path):
    """A node that says where it is and runs nothing."""
    return put(path, '#!/bin/sh\necho "node=$0"\n')


class FindBin(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.home = os.path.join(self.tmp, 'home')
        os.makedirs(self.home)
        self.cache = os.path.join(self.tmp, 'state', 'codex-path')
        self.diag = os.path.join(self.tmp, 'state', 'codex-probe.json')
        os.makedirs(os.path.dirname(self.cache))

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def run_sh(self, body, path=SHORT, extra=None, timeout=20):
        env = {'HOME': self.home, 'PATH': path}
        env.update(extra or {})
        script = SH + '\n' + body
        return subprocess.run(['/bin/sh', '-c', script, 'sh', self.cache, self.diag], env=env, capture_output=True, text=True, timeout=timeout)

    def need(self, name='codex', **kw):
        """pb_need, then print what it found and the node the found folder's PATH gives."""
        return self.run_sh(f'pb_need {name} "$1" "$2"\necho "b=$b"\necho "node=$(command -v node)"', **kw)

    def nvm(self, version):
        return os.path.join(self.home, '.nvm', 'versions', 'node', version, 'bin')

    def test_codex_only_in_nvm_newest_version_with_its_own_node(self):
        for v in ('v9.11.2', 'v20.1.0', 'v24.18.0', 'v22.3.0'):
            node_codex(os.path.join(self.nvm(v), 'codex'))
            fake_node(os.path.join(self.nvm(v), 'node'))
        r = self.need()
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn(f'b={self.nvm("v24.18.0")}/codex\n', r.stdout)
        # `#!/usr/bin/env node` resolves to the node beside codex, not another one on the PATH.
        self.assertIn(f'node={self.nvm("v24.18.0")}/node\n', r.stdout)
        self.assertEqual(read(self.cache), f'{self.nvm("v24.18.0")}/codex\n')
        self.assertEqual(r.stderr, '')

    def test_node_from_the_same_folder_beats_one_already_on_the_path(self):
        node_codex(os.path.join(self.nvm('v22.3.0'), 'codex'))
        fake_node(os.path.join(self.nvm('v22.3.0'), 'node'))
        other = os.path.join(self.tmp, 'other')
        fake_node(os.path.join(other, 'node'))
        r = self.run_sh('pb_need codex "$1" "$2"\nexec env node', path=f'{SHORT}:{other}')
        self.assertEqual(r.stdout.strip(), f'node={self.nvm("v22.3.0")}/node')

    def test_nvm_bin_is_tried_first(self):
        node_codex(os.path.join(self.nvm('v24.18.0'), 'codex'))
        chosen = os.path.join(self.tmp, 'pinned', 'bin')
        node_codex(os.path.join(chosen, 'codex'))
        r = self.need(extra={'NVM_BIN': chosen})
        self.assertIn(f'b={chosen}/codex\n', r.stdout)

    def test_the_path_wins_over_any_install_folder(self):
        node_codex(os.path.join(self.nvm('v24.18.0'), 'codex'))
        mine = os.path.join(self.tmp, 'mine')
        put(os.path.join(mine, 'codex'), '#!/bin/sh\n')
        r = self.need(path=f'{mine}:{SHORT}')
        self.assertIn(f'b={mine}/codex\n', r.stdout)

    def test_other_installs_volta_bun_npm_global_homebrew_style(self):
        for rel in ('.volta/bin', '.bun/bin', '.npm-global/bin', '.local/share/mise/shims', '.asdf/shims', '.local/bin'):
            with self.subTest(rel=rel):
                d = os.path.join(self.home, rel)
                put(os.path.join(d, 'codex'), '#!/bin/sh\n')
                r = self.need()
                self.assertIn(f'b={d}/codex\n', r.stdout)
                shutil.rmtree(os.path.join(self.home, rel.split('/')[0]))
                os.remove(self.cache)

    def test_fnm_node_versions(self):
        base = os.path.join(self.home, '.local', 'share', 'fnm', 'node-versions')
        for v in ('v18.0.0', 'v22.1.0'):
            node_codex(os.path.join(base, v, 'installation', 'bin', 'codex'))
        r = self.need()
        self.assertIn(f'b={base}/v22.1.0/installation/bin/codex\n', r.stdout)

    def test_a_node_script_whose_folder_has_no_node_gets_one_found_the_same_way(self):
        npm = os.path.join(self.home, '.npm-global', 'bin')
        node_codex(os.path.join(npm, 'codex'))
        fake_node(os.path.join(self.home, '.volta', 'bin', 'node'))
        r = self.need()
        self.assertIn(f'b={npm}/codex\n', r.stdout)
        self.assertIn(f'node={self.home}/.volta/bin/node\n', r.stdout)

    def test_a_native_codex_needs_no_node(self):
        put(os.path.join(self.home, '.local', 'bin', 'codex'), '\x7fELF not a script\n')
        r = self.need()
        self.assertEqual(r.returncode, 0)
        self.assertIn('node=\n', r.stdout)

    def test_the_saved_path_is_used_and_a_gone_one_is_searched_again(self):
        odd = os.path.join(self.tmp, 'odd', 'bin')
        put(os.path.join(odd, 'codex'), '#!/bin/sh\n')
        with open(self.cache, 'w') as f:
            f.write(f'{odd}/codex\n')
        self.assertIn(f'b={odd}/codex\n', self.need().stdout)
        shutil.rmtree(odd)
        node_codex(os.path.join(self.nvm('v22.3.0'), 'codex'))
        self.assertIn(f'b={self.nvm("v22.3.0")}/codex\n', self.need().stdout)
        self.assertEqual(read(self.cache), f'{self.nvm("v22.3.0")}/codex\n')

    def test_the_login_shell_is_the_last_resort(self):
        far = os.path.join(self.tmp, 'far', 'bin')
        put(os.path.join(far, 'codex'), '#!/bin/sh\n')
        # A login shell that prints a greeting before the answer, as some profiles do.
        shell = put(os.path.join(self.tmp, 'fakeshell'), f'#!/bin/sh\necho "welcome"\n[ "$3" = codex ] && echo "{far}/codex"\n')
        r = self.need(extra={'SHELL': shell})
        self.assertIn(f'b={far}/codex\n', r.stdout)
        self.assertEqual(r.stderr, '')

    def test_a_hanging_login_shell_is_given_up_after_5_seconds(self):
        shell = put(os.path.join(self.tmp, 'slowshell'), '#!/bin/sh\nexec sleep 30\n')
        t = time.time()
        r = self.need(extra={'SHELL': shell})
        self.assertLess(time.time() - t, 9)
        self.assertEqual(r.returncode, 127)
        self.assertEqual(r.stderr, '')

    def test_no_codex_anywhere_exits_127_says_why_prints_nothing(self):
        r = self.need()
        self.assertEqual(r.returncode, 127)
        self.assertEqual((r.stdout, r.stderr), ('', ''))
        d = json.loads(read(self.diag))
        self.assertEqual(d['error'], 'codex not found')
        self.assertEqual(d['path'], SHORT)
        self.assertLess(abs(d['at'] / 1000 - time.time()), 10)
        self.assertFalse(os.path.exists(self.cache))

    def test_claude_is_found_the_same_way(self):
        put(os.path.join(self.home, '.local', 'bin', 'claude'), '#!/bin/sh\necho claude-ran "$@"\n')
        r = self.run_sh('pb_need claude "" ""\nexec "$b" auth status')
        self.assertEqual(r.stdout, 'claude-ran auth status\n')


if __name__ == '__main__':
    unittest.main()

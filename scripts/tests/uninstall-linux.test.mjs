// The uninstall script, run for real on a fake install in a temp HOME. Every
// command that could reach the machine (systemctl, loginctl, tailscale,
// package managers, ufw, userdel, sudo…) is a stub that only logs its call.
// node --experimental-strip-types --test scripts/tests/*.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const UNINSTALL = new URL('../uninstall-linux.sh', import.meta.url).pathname
const INSTALL = new URL('../install-linux.sh', import.meta.url).pathname
const SERVER = 'remote-control-conductor-server'

const STUBBED = [
  'systemctl', 'loginctl', 'tailscale', 'apt-get', 'dnf', 'yum', 'pacman', 'zypper', 'apk', 'rpm', 'ufw', 'firewall-cmd',
  'userdel', 'deluser', 'pkill', 'pgrep', 'tmux', 'systemd-run', 'who', 'ss', 'sudo', 'runuser', 'curl',
]

/** What a stub answers, by its command line; anything else: nothing, exit 0. */
const STUB = `#!/usr/bin/env bash
echo "$(basename "$0") $*" >>"$STUB_ROOT/log"
case "$(basename "$0") $*" in
  "systemctl --user show -p FragmentPath --value "*) f="$HOME/.config/systemd/user/\${*: -1}"; [[ -e "$f" ]] && echo "$f"; exit 0 ;;
  "loginctl show-user "*) echo "\${STUB_LINGER:-yes}" ;;
  "tailscale debug prefs") echo '  "OperatorUser": "'"\${STUB_OPERATOR:-}"'",' ;;
  "tmux -V") echo "tmux 3.4" ;;
  "pgrep "*) exit 1 ;;
  "sudo -n "* | "sudo -v") exit "\${STUB_SUDO_STATUS:-0}" ;;
  "sudo -H -u "*) shift 3; [[ "$1" == env ]] && shift; exec env HOME="$STUB_OTHER_HOME" "$@" ;;
  "sudo "*) exec "$@" ;;
  "userdel "*) touch "$STUB_ROOT/deleted" ;;
esac
exit 0
`

/** A machine after install: the server, Claude Code, two accounts, hooks, records. */
function fakeInstall() {
  const root = mkdtempSync(join(tmpdir(), 'cm-uninstall-'))
  const home = join(root, 'home')
  const write = (path, text, mode) => {
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, text)
    if (mode) chmodSync(path, mode)
  }
  const hook = (state) => ({ hooks: [{ type: 'command', command: `sh '${home}/.claude-manager/hook.sh' ${state}` }] })
  write(join(home, '.local/bin', SERVER), '#!/bin/sh\necho "x 0.11.0-cm.4"\n', 0o755)
  write(join(home, '.local/share/claude/versions/2.1.0'), 'bin')
  symlinkSync(join(home, '.local/share/claude/versions/2.1.0'), join(home, '.local/bin/claude'))
  write(join(home, '.config/systemd/user', `${SERVER}.service`), '[Unit]\n')
  write(join(home, '.config', SERVER, 'config.toml'), 'include_default = true\n')
  write(join(home, '.local/state', SERVER, 'clients.json'), '[]')
  write(join(home, '.claude-manager/hook.sh'), '#!/bin/sh\n')
  write(join(home, '.claude-manager/installed'), 'claude\n')
  const mine = { hooks: [{ type: 'command', command: 'notify-send done' }] }
  write(join(home, '.claude/settings.json'), JSON.stringify({ model: 'opus', hooks: { Stop: [hook('idle'), mine], UserPromptSubmit: [hook('working')] } }))
  write(join(home, '.claude-accounts/work/settings.json'), JSON.stringify({ hooks: { SessionEnd: [hook('ended')] } }))
  write(join(home, '.claude-accounts/work/.credentials.json'), 'secret')
  write(join(home, '.ssh/authorized_keys'), 'ssh-ed25519 AAAAmine me@laptop\nssh-ed25519 AAAAapp claude-manager@PC\n', 0o600)
  write(join(home, '.profile'), '# profile\n\n# Ajouté par Claude Manager\nexport PATH="$HOME/.local/bin:$PATH"\n')
  write(
    join(root, 'var/installed'),
    'tmux\npkg:curl\ntailscale\nlinger:root\nufw:allow from 192.168.1.0/24 to any port 7443 proto tcp\nuser:bob\n',
  )
  for (const name of STUBBED) write(join(root, 'bin', name), STUB, 0o755)
  // Root, whoever runs the tests: the same answers everywhere.
  write(join(root, 'bin/id'), '#!/usr/bin/env bash\ncase "$*" in\n  -un) echo root ;; -u) echo 0 ;;\n  *) exec /usr/bin/id "$@" ;;\nesac\n', 0o755)
  return { root, home }
}

/** Runs the uninstall away from any terminal (setsid), with only `env`. */
function uninstall({ root, home }, env = {}) {
  const result = spawnSync('setsid', ['bash', UNINSTALL], {
    encoding: 'utf8',
    env: {
      PATH: `${join(root, 'bin')}:/usr/bin:/bin`,
      HOME: home,
      CM_USER: '-',
      CM_RECORD_DIR: join(root, 'var'),
      XDG_RUNTIME_DIR: join(root, 'run'),
      STUB_ROOT: root,
      ...env,
    },
  })
  const out = (result.stdout + result.stderr).replace(/\x1b\[[0-9;]*m/g, '')
  const lines = out.split('\n').filter((line) => line.startsWith('cm:'))
  const log = existsSync(join(root, 'log')) ? readFileSync(join(root, 'log'), 'utf8') : ''
  return { status: result.status, out, lines, log }
}

/** Every file and folder of the home and the notes, with size and time: what a run changed. */
function snapshot(root) {
  const dirs = [join(root, 'home'), join(root, 'var')]
  return spawnSync('find', [...dirs, '-printf', '%p %s %T@\n'], { encoding: 'utf8' }).stdout.split('\n').sort().join('\n')
}

const at = (home, path) => existsSync(join(home, path))

test('removes the server, keeps what nobody said to remove, and is idempotent', () => {
  const machine = fakeInstall()
  const { root, home } = machine
  try {
    const first = uninstall(machine, { CM_YES: '1', CM_REMOVE: '' })
    assert.equal(first.status, 0, first.out)
    for (const line of ['service', 'server', 'config', 'data', 'hooks', 'claude-manager', 'firewall', 'linger']) {
      assert.ok(first.lines.includes(`cm:removed ${line}`), `cm:removed ${line}\n${first.out}`)
    }
    for (const line of ['tmux', 'claude', 'accounts', 'ssh-keys', 'packages', 'tailscale']) {
      assert.ok(first.lines.includes(`cm:kept ${line}`), `cm:kept ${line}\n${first.out}`)
    }
    assert.equal(first.lines.at(-1), 'cm:done')

    for (const gone of [`.local/bin/${SERVER}`, `.config/systemd/user/${SERVER}.service`, `.config/${SERVER}`, `.local/state/${SERVER}`, '.claude-manager']) {
      assert.ok(!at(home, gone), gone)
    }
    for (const kept of ['.local/bin/claude', '.local/share/claude', '.claude-accounts/work/.credentials.json', '.claude']) {
      assert.ok(at(home, kept), kept)
    }
    // Only Claude Manager's hooks go; the rest of the file stays.
    assert.deepEqual(JSON.parse(readFileSync(join(home, '.claude/settings.json'), 'utf8')), {
      model: 'opus',
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'notify-send done' }] }] },
    })
    assert.deepEqual(JSON.parse(readFileSync(join(home, '.claude-accounts/work/settings.json'), 'utf8')), {})
    assert.match(readFileSync(join(home, '.ssh/authorized_keys'), 'utf8'), /claude-manager@PC/)
    assert.match(readFileSync(join(home, '.profile'), 'utf8'), /Ajouté par Claude Manager/, 'claude is still in ~/.local/bin')
    // The service through systemd, the rule and the linger the install noted.
    assert.match(first.log, /^systemctl --user disable --now remote-control-conductor-server.service$/m)
    assert.match(first.log, /^ufw --force delete allow from 192.168.1.0\/24 to any port 7443 proto tcp$/m)
    assert.match(first.log, /^loginctl disable-linger root$/m)
    assert.doesNotMatch(first.log, /apt-get .*remove|userdel|tailscale (set|logout)/)
    // What was undone is no longer noted; the rest (and another user's) stays.
    assert.equal(readFileSync(join(root, 'var/installed'), 'utf8'), 'tmux\npkg:curl\ntailscale\nuser:bob\n')

    const before = snapshot(root)
    const second = uninstall(machine, { CM_YES: '1', CM_REMOVE: '', STUB_LINGER: 'no' })
    assert.equal(second.status, 0, second.out)
    assert.deepEqual(
      second.lines.filter((line) => !line.startsWith('cm:kept')),
      ['cm:done'],
      second.out,
    )
    assert.equal(snapshot(root), before)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('removes the dependencies CM_REMOVE names, in the home only', () => {
  const machine = fakeInstall()
  const { root, home } = machine
  try {
    const run = uninstall(machine, { CM_YES: '1', CM_REMOVE: 'claude,accounts,ssh-keys' })
    assert.equal(run.status, 0, run.out)
    for (const line of ['claude', 'accounts', 'ssh-keys']) assert.ok(run.lines.includes(`cm:removed ${line}`), run.out)
    for (const gone of ['.local/bin/claude', '.local/share/claude', '.claude-accounts']) assert.ok(!at(home, gone), gone)
    assert.ok(at(home, '.claude/settings.json'), '~/.claude stays')
    assert.equal(readFileSync(join(home, '.ssh/authorized_keys'), 'utf8'), 'ssh-ed25519 AAAAmine me@laptop\n')
    assert.equal(statSync(join(home, '.ssh/authorized_keys')).mode & 0o777, 0o600)
    assert.equal(readFileSync(join(home, '.profile'), 'utf8'), '# profile\n', '~/.local/bin is empty now')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a dry run changes nothing, and says what it would do', () => {
  const machine = fakeInstall()
  const { root } = machine
  try {
    const before = snapshot(root)
    const run = uninstall(machine, {
      CM_DRY_RUN: '1',
      CM_REMOVE: 'tailscale,tmux,packages,claude,accounts,ssh-keys,user',
      // This very session comes over Tailscale.
      SSH_CONNECTION: '100.101.1.2 50000 100.64.0.5 22',
    })
    assert.equal(run.status, 0, run.out)
    assert.equal(snapshot(root), before)
    assert.match(run.out, /\(essai\) rm -rf -- .*\/\.local\/bin\/remote-control-conductor-server/)
    assert.match(run.out, /\(essai\) sh -c env DEBIAN_FRONTEND=noninteractive apt-get remove -y -qq tmux/)
    assert.match(run.out, /\(essai\) sh -c env DEBIAN_FRONTEND=noninteractive apt-get remove -y -qq curl/)
    assert.match(run.out, /\(essai\) detach .*tailscale logout.*apt-get remove -y -qq tailscale/)
    assert.ok(run.lines.includes('cm:removing tailscale'), run.out)
    assert.ok(run.lines.includes('cm:kept user'), 'never the user running the script')
    // Tailscale last: nothing after it but the end.
    assert.deepEqual(run.lines.slice(-2), ['cm:removing tailscale', 'cm:done'])
    // Only questions to the machine reached the stubs.
    for (const line of run.log.trim().split('\n')) {
      assert.match(line, /^(tmux (ls|-V)|ss |who |sudo -n |systemctl --user show |pgrep |loginctl show-user |apt-get -s |tailscale debug prefs)/, line)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('without a terminal nor CM_YES=1, refuses and changes nothing', () => {
  const machine = fakeInstall()
  const { root } = machine
  try {
    const before = snapshot(root)
    const run = uninstall(machine)
    assert.equal(run.status, 1)
    assert.deepEqual(run.lines, ['cm:refused'])
    assert.match(run.out, /CM_YES=1/)
    assert.equal(snapshot(root), before)
    const bad = uninstall(machine, { CM_YES: '1', CM_REMOVE: 'everything' })
    assert.equal(bad.status, 1)
    assert.match(bad.out, /« everything » inconnu/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("keeps hook.sh while a settings.json it can't rewrite still calls it", () => {
  const machine = fakeInstall()
  const { root, home } = machine
  try {
    writeFileSync(join(home, '.claude-accounts/work/settings.json'), `{oops ${home}/.claude-manager/hook.sh`)
    const run = uninstall(machine, { CM_YES: '1', CM_REMOVE: '' })
    assert.equal(run.status, 0, run.out)
    assert.ok(run.lines.includes('cm:kept hooks'), run.out)
    assert.ok(at(home, '.claude-manager/hook.sh'))
    assert.ok(!at(home, '.claude-manager/installed'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("as root, for a dedicated user: its server through sudo -u, then the user itself", () => {
  const machine = fakeInstall()
  const { root, home } = machine
  try {
    // ghost, uid 1001, home = the fake home; gone once userdel ran.
    writeFileSync(
      join(root, 'bin/id'),
      `#!/usr/bin/env bash\ncase "$*" in\n  -un) echo root ;; -u) echo 0 ;;\n  ghost) [[ -e "$STUB_ROOT/deleted" ]] && exit 1; echo "uid=1001(ghost)" ;;\n  "-u ghost") [[ -e "$STUB_ROOT/deleted" ]] && exit 1; echo 1001 ;;\n  *) exec /usr/bin/id "$@" ;;\nesac\n`,
      { mode: 0o755 },
    )
    writeFileSync(
      join(root, 'bin/getent'),
      `#!/usr/bin/env bash\nif [[ "$*" == "passwd ghost" ]]; then [[ -e "$STUB_ROOT/deleted" ]] && exit 2; echo "ghost:x:1001:1001::${home}:/bin/bash"; exit 0; fi\nexec /usr/bin/getent "$@"\n`,
      { mode: 0o755 },
    )
    writeFileSync(join(root, 'var/installed'), 'tmux\nlinger:ghost\nuser:ghost\n')
    const run = uninstall(machine, { CM_USER: 'ghost', CM_YES: '1', CM_REMOVE: 'user', STUB_OTHER_HOME: home, HOME: '/nonexistent' })
    assert.equal(run.status, 0, run.out)
    assert.match(run.log, /^sudo -H -u ghost env CM_STAGE=inventory /m)
    assert.match(run.log, /^sudo -H -u ghost env CM_STAGE=user CM_DRY_RUN= CM_DO= bash -s$/m)
    assert.match(run.log, /^loginctl disable-linger ghost$/m)
    assert.match(run.log, /^userdel -r ghost$/m)
    assert.ok(run.lines.includes('cm:removed server') && run.lines.includes('cm:removed user'), run.out)
    assert.ok(!at(home, `.local/bin/${SERVER}`))
    assert.equal(readFileSync(join(root, 'var/installed'), 'utf8'), 'tmux\n')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('without root nor sudo: its own part, and says what needs root', () => {
  const machine = fakeInstall()
  const { root, home } = machine
  try {
    writeFileSync(
      join(root, 'bin/id'),
      `#!/usr/bin/env bash\ncase "$*" in\n  -un) echo alice ;; -u) echo 1000 ;; -nG) echo alice ;; alice) echo "uid=1000(alice)" ;; "-u alice") echo 1000 ;;\n  *) exec /usr/bin/id "$@" ;;\nesac\n`,
      { mode: 0o755 },
    )
    writeFileSync(join(root, 'var/installed'), 'tmux\nlinger:alice\nufw:allow from 10.0.0.0/8 to any port 7443 proto tcp\n')
    const run = uninstall(machine, { CM_YES: '1', CM_REMOVE: 'tmux', STUB_SUDO_STATUS: '1' })
    assert.equal(run.status, 0, run.out)
    assert.ok(run.lines.includes('cm:removed server'), run.out)
    for (const line of ['tmux', 'firewall', 'linger']) assert.ok(run.lines.includes(`cm:needs-root ${line}`), `${line}\n${run.out}`)
    assert.match(run.out, /\| sudo CM_USER=alice bash/)
    assert.doesNotMatch(run.log, /ufw --force|disable-linger|apt-get .*remove/)
    assert.ok(!at(home, `.local/bin/${SERVER}`))
    assert.equal(readFileSync(join(root, 'var/installed'), 'utf8'), 'tmux\nlinger:alice\nufw:allow from 10.0.0.0/8 to any port 7443 proto tcp\n')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('without sudo, removes the tmux the install put in the home', () => {
  const machine = fakeInstall()
  const { root, home } = machine
  try {
    writeFileSync(
      join(root, 'bin/id'),
      `#!/usr/bin/env bash\ncase "$*" in\n  -un) echo alice ;; -u) echo 1000 ;; -nG) echo alice ;; alice) echo "uid=1000(alice)" ;; "-u alice") echo 1000 ;;\n  *) exec /usr/bin/id "$@" ;;\nesac\n`,
      { mode: 0o755 },
    )
    writeFileSync(join(root, 'var/installed'), '')
    const dir = join(home, '.local/share/claude-manager/tmux')
    mkdirSync(join(dir, 'lib'), { recursive: true })
    writeFileSync(join(dir, 'tmux'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    writeFileSync(join(dir, 'lib/libutempter.so.0'), 'lib')
    writeFileSync(
      join(home, '.local/bin/tmux'),
      '#!/bin/sh\n# Claude Manager : tmux installé sans sudo, dans ~/.local/share/claude-manager/tmux.\nexec "$HOME/.local/share/claude-manager/tmux/tmux" "$@"\n',
      { mode: 0o755 },
    )
    const run = uninstall(machine, { CM_YES: '1', CM_REMOVE: 'tmux', STUB_SUDO_STATUS: '1' })
    assert.equal(run.status, 0, run.out)
    assert.ok(run.lines.includes('cm:removed tmux'), run.out)
    assert.ok(!run.lines.includes('cm:needs-root tmux'), run.out)
    assert.ok(!at(home, '.local/share/claude-manager'), 'its folder')
    assert.ok(!at(home, '.local/bin/tmux'), 'its launcher')
    assert.doesNotMatch(run.log, /(apt-get|dnf|yum|pacman|zypper|apk) .*(remove|erase|purge|del)/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the install notes what it installed, once each, without losing earlier notes', () => {
  const root = mkdtempSync(join(tmpdir(), 'cm-records-'))
  try {
    const run = (body) =>
      spawnSync('setsid', ['bash', '-c', `set -euo pipefail; CM_SOURCE_ONLY=1 source "${INSTALL}"; SUDO=""; ${body}`], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: join(root, 'home'), CM_RECORD_DIR: join(root, 'var') },
      })
    let result = run('record_machine; record_user')
    assert.equal(result.status, 0, result.stderr)
    assert.equal(readFileSync(join(root, 'var/installed'), 'utf8'), '', 'the file says the notes exist')
    assert.equal(readFileSync(join(root, 'home/.claude-manager/installed'), 'utf8'), '')
    result = run('record_machine tmux; record_machine "ufw:allow from 10.0.0.0/8 to any port 7443 proto tcp"; record_user claude')
    assert.equal(result.status, 0, result.stderr)
    result = run('record_machine tmux; record_machine user:claude; record_user claude')
    assert.equal(result.status, 0, result.stderr)
    assert.equal(
      readFileSync(join(root, 'var/installed'), 'utf8'),
      'tmux\nufw:allow from 10.0.0.0/8 to any port 7443 proto tcp\nuser:claude\n',
    )
    assert.equal(readFileSync(join(root, 'home/.claude-manager/installed'), 'utf8'), 'claude\n')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('sourcing it runs nothing', () => {
  const result = spawnSync('bash', ['-c', `CM_SOURCE_ONLY=1 source "${UNINSTALL}"; echo sourced`], { encoding: 'utf8' })
  assert.equal(result.stdout.trim(), 'sourced')
})

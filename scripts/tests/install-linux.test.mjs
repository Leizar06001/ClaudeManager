// The install script's functions, run by bash without installing anything.
// node --experimental-strip-types --test scripts/tests/*.test.mjs
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const SCRIPT = new URL('../install-linux.sh', import.meta.url).pathname

/** Runs `body` with the script's functions, away from any terminal (setsid). */
function run(body, args = [], env = {}) {
  const result = spawnSync(
    'setsid',
    ['bash', '-c', `set -euo pipefail; CM_SOURCE_ONLY=1 source "${SCRIPT}"; ${body}`, 'test', ...args],
    { encoding: 'utf8', env: { ...process.env, ...env } },
  )
  return { out: result.stdout.trim(), err: result.stderr, status: result.status }
}

const ROUTES = `192.168.1.0/24 dev eth0 proto kernel scope link src 192.168.1.23
172.17.0.0/16 dev docker0 proto kernel scope link src 172.17.0.1 linkdown
10.8.0.0/24 dev wg0 proto kernel scope link src 10.8.0.2
172.20.16.0/20 dev eth1 proto kernel scope link src 172.20.20.5
100.64.0.0/10 dev tailscale0 proto kernel scope link src 100.101.102.103
203.0.113.0/24 dev eth2 proto kernel scope link src 203.0.113.9`

const ADDRESSES = `2: eth0    inet 192.168.1.23/24 brd 192.168.1.255 scope global dynamic eth0\\       valid_lft 80000sec preferred_lft 80000sec
3: docker0    inet 172.17.0.1/16 brd 172.17.255.255 scope global docker0\\       valid_lft forever preferred_lft forever
4: tailscale0    inet 100.101.102.103/32 scope global tailscale0\\       valid_lft forever preferred_lft forever
5: eth1    inet 172.20.20.5/20 brd 172.20.31.255 scope global eth1\\       valid_lft forever preferred_lft forever`

test('finds the local networks, not containers, VPNs or public ones', () => {
  assert.equal(run('lan_subnets "$1"', [ROUTES]).out, '172.20.16.0/20\n192.168.1.0/24')
  assert.equal(run('lan_addresses "$1"', [ADDRESSES]).out, '172.20.20.5\n192.168.1.23')
  assert.equal(run('lan_subnets ""').out, '')
})

test('lists them for allow_from, with the machine itself', () => {
  assert.equal(run('printf "192.168.1.0/24\\n10.0.0.0/8\\n" | allow_list').out, '"192.168.1.0/24", "10.0.0.0/8", "127.0.0.0/8", "::1/128"')
  assert.equal(run('printf "" | allow_list').out, '"127.0.0.0/8", "::1/128"')
})

test('reads the mode a configuration is in', () => {
  const mode = (config) => run('printf "%s" "$1" | config_mode', [config]).out
  assert.equal(mode(''), 'tailscale')
  assert.equal(mode('include_default = true\n'), 'tailscale')
  assert.equal(mode('listen = "127.0.0.1:7443"\n'), 'ssh')
  assert.equal(mode('allow_from = ["192.168.1.0/24", "127.0.0.0/8"]\n'), 'lan')
  // Only the top level counts.
  assert.equal(mode('[other]\nallow_from = ["x"]\n'), 'tailscale')
})

test('writes listen and allow_from, keeps the rest, and the result is TOML', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cm-config-'))
  try {
    const file = join(dir, 'sub', 'config.toml')
    const set = (listen, allow) => {
      const result = run('set_network_config "$1" "$2" "$3"', [file, listen, allow])
      assert.equal(result.status, 0, result.err)
      return readFileSync(file, 'utf8')
    }
    // A new file.
    assert.equal(set('127.0.0.1:7443', ''), 'listen = "127.0.0.1:7443"\n')
    writeFileSync(
      file,
      'include_default = true\nlisten = "0.0.0.0:7443"\nallow_from = [\n  "10.0.0.0/8",\n  "127.0.0.0/8",\n]\ntmux_session = "ai"\n\n[table]\nallow_from = "kept"\n',
    )
    const lan = set('', '"192.168.1.0/24", "127.0.0.0/8", "::1/128"')
    assert.equal(
      lan,
      'allow_from = ["192.168.1.0/24", "127.0.0.0/8", "::1/128"]\ninclude_default = true\ntmux_session = "ai"\n\n[table]\nallow_from = "kept"\n',
    )
    const back = set('', '')
    assert.equal(back, 'include_default = true\ntmux_session = "ai"\n\n[table]\nallow_from = "kept"\n')
    const ssh = set('127.0.0.1:7443', '')
    const parsed = execFileSync('python3', ['-c', 'import json,sys,tomllib; print(json.dumps(tomllib.load(open(sys.argv[1], "rb"))))', file], {
      encoding: 'utf8',
    })
    assert.deepEqual(JSON.parse(parsed), { listen: '127.0.0.1:7443', include_default: true, tmux_session: 'ai', table: { allow_from: 'kept' } })
    assert.equal(run('config_mode <"$1"', [file]).out, 'ssh')
    assert.ok(ssh.startsWith('listen'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('without a terminal: the variables, else the defaults, never a new user', () => {
  assert.equal(run('choose_network ""').out, 'tailscale')
  assert.equal(run('choose_network lan').out, 'lan', 'the mode already chosen stays')
  assert.equal(run('choose_network lan', [], { CM_NETWORK: 'ssh' }).out, 'ssh')
  assert.equal(run('choose_network ""', [], { CM_NO_TAILSCALE: '1' }).out, 'lan')
  const bad = run('choose_network ""', [], { CM_NETWORK: 'wifi' })
  assert.notEqual(bad.status, 0)
  assert.match(bad.err, /tailscale, lan ou ssh/)

  const me = execFileSync('id', ['-un'], { encoding: 'utf8' }).trim()
  assert.equal(run('choose_user').out, me)
  assert.equal(run('choose_user', [], { CM_USER: '-' }).out, me)
  assert.equal(run('choose_user', [], { CM_USER: 'claude' }).out, 'claude')
  assert.notEqual(run('choose_user', [], { CM_USER: 'Bad Name' }).status, 0)
})

test('the dedicated user gets this very script: its functions and constants', () => {
  // As admin_stage sends it to as_user, to a bash with an empty environment.
  const shipped = run(
    '{ declare -p CM_PORT NOT_LAN; declare -f; echo \'echo "port $CM_PORT"; lan_subnets "$ROUTES"\'; } | env -i PATH="$PATH" ROUTES="$1" bash -s',
    [ROUTES],
  )
  assert.equal(shipped.status, 0, shipped.err)
  assert.equal(shipped.out, 'port 7443\n172.20.16.0/20\n192.168.1.0/24')
})

test('sourcing it runs nothing', () => {
  const result = run('echo sourced')
  assert.equal(result.out, 'sourced')
})

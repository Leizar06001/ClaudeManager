// Visual check of the UI with fake hosts (src/dev/mock.ts): starts Vite,
// drives a headless Chromium through the main screens and writes
// screenshots to screenshots/. Run from WSL: `npm run visual`.

import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const out = join(root, 'screenshots')
mkdirSync(out, { recursive: true })

process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(root, '.playwright')
// Windows' own fonts (Segoe UI, Consolas) when run from WSL, as in the app.
// Copied to a local folder: fontconfig scanning all of /mnt/c/Windows/Fonts
// through WSL takes minutes.
const windowsFonts = '/mnt/c/Windows/Fonts'
if (existsSync(windowsFonts)) {
  const fonts = join(root, '.tmp', 'fonts')
  mkdirSync(fonts, { recursive: true })
  for (const name of readdirSync(windowsFonts)) {
    if (/^(segoeui|seguisb|seguisym|seguiemj|consola|cascadia)/i.test(name) && !existsSync(join(fonts, name)))
      copyFileSync(join(windowsFonts, name), join(fonts, name))
  }
  const conf = join(root, '.tmp', 'fonts.conf')
  writeFileSync(
    conf,
    `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>${fonts}</dir><include ignore_missing="yes">/etc/fonts/fonts.conf</include><cachedir>${join(root, '.tmp', 'fontcache')}</cachedir></fontconfig>`,
  )
  process.env.FONTCONFIG_FILE = conf
}

const { chromium } = await import('playwright')

// Vite itself, not through npx: killing npx would leave Vite running.
const vite = spawn(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', '1420', '--strictPort'], {
  cwd: root,
  stdio: ['ignore', 'pipe', 'inherit'],
})
await new Promise((ready, fail) => {
  vite.stdout.on('data', (chunk) => String(chunk).includes(':1420') && ready())
  vite.on('exit', (code) => fail(new Error(`vite exited with ${code}`)))
})

const browser = await chromium.launch()
const failures = []
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } })
  page.on('pageerror', (error) => failures.push(`page error: ${error.message}`))
  const shot = async (name) => {
    await page.waitForTimeout(250)
    await page.screenshot({ path: join(out, `${name}.png`) })
    console.log(`screenshots/${name}.png`)
  }

  page.setDefaultTimeout(60_000)
  // The first load is slow: Vite prepares the dependencies through /mnt/d.
  await page.goto('http://127.0.0.1:1420/?mock', { timeout: 180_000, waitUntil: 'domcontentloaded' })
  await page.getByText('Plan.md listing').waitFor({ timeout: 180_000 })
  page.on('dialog', (dialog) => {
    failures.push(`a native dialog: ${dialog.message()}`)
    void dialog.dismiss()
  })
  if (await page.getByText('À voir').count()) failures.push('Remote Control still has an « À voir » block')
  // A machine's badge leads to where it's dealt with.
  await page.locator('.meta-line', { hasText: 'Atelier' }).first().locator('.badge-link', { hasText: 'màj serveur' }).waitFor()
  await page.locator('.nav-item', { hasText: 'Atelier' }).locator('.badge-link', { hasText: 'màj serveur' }).click()
  await page.locator('#host-machine.flash').getByRole('button', { name: /Mettre à jour le serveur/ }).waitFor()
  await shot('01b-badge-update')
  await page.getByRole('button', { name: 'Désinstaller le serveur de cette machine…' }).click()
  await page.locator('.dialog-body', { hasText: 'Non par défaut' }).locator('button[type=submit]', { hasText: 'Désinstaller' }).click()
  await page.getByRole('button', { name: 'retirer Atelier de l’app' }).waitFor()
  await page.getByRole('button', { name: 'Remote Control' }).click()
  await shot('01-overview')

  await page.locator('.nav-item', { hasText: 'Atelier' }).click()
  await page.getByText('Demande un mot de passe').waitFor()
  await page.getByText('État de la machine').waitFor()
  await page.getByText(/Go libres sur/).waitFor()
  await shot('02-host')

  // A key with a passphrase: locked, unlocked for a while, locked again.
  const sshCard = page.locator('section.card', { hasText: 'Accès SSH' })
  await sshCard.locator('select').first().selectOption('C:\\Users\\Alex\\.ssh\\id_ed25519')
  await sshCard.getByText('Verrouillée', { exact: true }).waitFor()
  await sshCard.getByText('La clé est verrouillée').waitFor()
  if (await sshCard.getByRole('button', { name: 'Installer la clé sur la machine' }).count())
    failures.push('a locked key offers to install the key')
  await sshCard.scrollIntoViewIfNeeded()
  await shot('02b-ssh-locked')
  await sshCard.getByRole('button', { name: 'Déverrouiller' }).click()
  await sshCard.getByText(/Déverrouillée jusqu’à/).waitFor({ timeout: 10_000 })
  await sshCard.getByText('Demande un mot de passe').waitFor()
  await shot('02c-ssh-unlocked')
  await sshCard.getByRole('button', { name: 'Verrouiller' }).click()
  await sshCard.getByText('Verrouillée', { exact: true }).waitFor()
  await sshCard.locator('select').first().selectOption({ index: 0 })
  await sshCard.getByText('Demande un mot de passe').waitFor()

  // Tailscale SSH: turned on, Tailscale asks to sign in again, then back to the key.
  await sshCard.getByRole('button', { name: 'passer à Tailscale SSH…' }).click()
  await sshCard.getByRole('button', { name: 'Activer Tailscale SSH' }).click()
  await page.getByRole('button', { name: 'Réauthentifier' }).waitFor()
  await shot('02d-tailscale-check')
  await page.getByRole('button', { name: 'Réauthentifier' }).waitFor({ state: 'detached' })
  await sshCard.getByText('Tailscale SSH', { exact: true }).waitFor()
  if (await sshCard.getByText('Phrase de passe').count()) failures.push('Tailscale SSH still shows the key rows')
  await shot('02e-tailscale-ssh')
  await sshCard.getByRole('button', { name: 'revenir à la clé' }).click()
  await page.locator('.dialog-body button[type=submit]').click()
  await sshCard.getByRole('button', { name: 'passer à Tailscale SSH…' }).waitFor()

  // Through an SSH tunnel, and back; another address for ssh.
  await sshCard.getByRole('button', { name: 'passer par un tunnel SSH…' }).click()
  await page.locator('.dialog-body button[type=submit]').click()
  await sshCard.getByText(/ouvert ici sur 127\.0\.0\.1:52811/).waitFor()
  await shot('02g-tunnel')
  await sshCard.getByRole('button', { name: 'y aller en direct…' }).click()
  await page.locator('.dialog-body button[type=submit]').click()
  await sshCard.getByRole('button', { name: 'passer par un tunnel SSH…' }).waitFor()
  await sshCard.locator('dd', { hasText: 'par défaut : atelier' }).getByRole('button', { name: 'modifier' }).click()
  await sshCard.getByPlaceholder('atelier').fill('192.168.1.20')
  await sshCard.getByRole('button', { name: 'Enregistrer' }).click()
  await sshCard.getByText('192.168.1.20', { exact: true }).waitFor()

  // Security as the machine says it, the PCs that drive it, pairing another.
  const securityCard = page.locator('section.card', { hasText: 'PC qui pilotent cette machine' })
  await securityCard.getByText('claude, sans sudo').waitFor()
  await securityCard.getByText(/Sans le tag tag:claude-host/).waitFor()
  await securityCard.locator('tr', { hasText: 'portable-ancien' }).getByRole('button', { name: 'Révoquer' }).click()
  await shot('02h-dialog')
  await page.locator('.dialog-body button[type=submit]').click()
  await securityCard.getByText('portable-ancien').waitFor({ state: 'detached' })
  if (await securityCard.locator('tr', { hasText: 'PC-ALEX' }).getByRole('button', { name: 'Révoquer' }).count())
    failures.push('this PC can revoke itself from the list')
  await securityCard.getByRole('button', { name: 'Appairer un autre PC…' }).click()
  await page.locator('.dialog-body input').fill('portable')
  await page.locator('.dialog-body button[type=submit]').click()
  await securityCard.getByText(/^aip1\./).waitFor()
  await securityCard.scrollIntoViewIfNeeded()
  await shot('02f-security')
  await page.locator('.nav-item', { hasText: 'vps-ovh' }).click()
  await page.getByText('Le serveur de cette machine est trop ancien').waitFor()
  await page.getByRole('button', { name: /Mettre à jour le serveur/ }).click()
  await page.locator('.dialog-body button[type=submit]').click()
  await page.getByText('Serveur mis à jour : 0.11.0-cm.4.').waitFor()
  if (await page.getByText('PC qui pilotent cette machine').count()) failures.push('an old server shows the PC list')
  await page.locator('.nav-item', { hasText: 'Atelier' }).click()
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.evaluate(() => window.scrollTo(0, 0))

  await page.locator('.nav-item', { hasText: 'Atelier' }).click({ button: 'right' })
  await shot('03-menu-host')
  await page.keyboard.press('Escape')

  // Terminals in the app: a shell, typing, a split with a session's window, a pane moved.
  await page.locator('.nav-item', { hasText: 'Atelier' }).click()
  await page.getByRole('button', { name: 'Terminal SSH', exact: true }).click()
  await page.locator('.term-pane').getByText('alex@atelier:~$').first().waitFor()
  await page.locator('.term-pane').first().click()
  await page.keyboard.type('ls')
  await page.keyboard.press('Enter')
  await page.locator('.term-pane').getByText('notes.md').waitFor()
  await page.getByTitle('Partager à droite').click()
  if ((await page.locator('.term-frame').count()) !== 2) failures.push('splitting did not give two terminals')
  // Font size: Ctrl + on the keyboard, and the right-click menu.
  const fontOf = () => page.locator('.term-pane').first().evaluate((element) => element.style.fontSize)
  const before = await fontOf()
  await page.locator('.term-pane').first().click()
  await page.keyboard.press('Control+=')
  if ((await fontOf()) === before) failures.push('Ctrl + did not make the terminal font bigger')
  await page.locator('.term-pane').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Taille normale (Ctrl 0)' }).waitFor()
  await shot('11c-terminal-menu')
  await page.getByRole('menuitem', { name: 'Taille normale (Ctrl 0)' }).click()
  if ((await fontOf()) !== before) failures.push('« Taille normale » did not reset the terminal font')
  await page.locator('.nav-item', { hasText: 'Remote Control' }).click()
  await page.getByRole('button', { name: /Terminal : la fenêtre/ }).first().click()
  await page.locator('.term-pane').getByText('Lecture de src/parser.rs').waitFor()
  if ((await page.locator('.term-tab').count()) !== 2) failures.push('the session window did not open in a new tab')
  await shot('11a-terminal-window')
  // Drag the session's pane onto the first tab: three terminals there.
  const bar = page.locator('.term-tab-body:not([hidden]) .term-bar').first()
  const box = await bar.boundingBox()
  await page.mouse.move(box.x + 30, box.y + 8)
  await page.mouse.down()
  await page.mouse.move(box.x + 60, box.y + 20, { steps: 4 })
  const firstTab = await page.locator('.term-tab').first().boundingBox()
  await page.mouse.move(firstTab.x + 20, firstTab.y + 10, { steps: 6 })
  await page.mouse.up()
  if ((await page.locator('.term-tab').count()) !== 1) failures.push('dragging a pane onto a tab did not move it')
  if ((await page.locator('.term-tab-body:not([hidden]) .term-frame').count()) !== 3) failures.push('the moved pane is not in the tab')
  await shot('11b-terminals-split')
  // The session's pane wears its account's color; a second tab, dragged before the first.
  if (!(await page.locator('.term-bar .swatch').count())) failures.push('the session pane has no account color')
  await page.getByTitle('Nouveau terminal').click()
  await page.locator('.term-add-menu').getByRole('button', { name: 'vps-ovh' }).click()
  const second = await page.locator('.term-tab').nth(1).boundingBox()
  const first = await page.locator('.term-tab').nth(0).boundingBox()
  await page.mouse.move(second.x + 20, second.y + 10)
  await page.mouse.down()
  await page.mouse.move(second.x - 10, second.y + 10, { steps: 3 })
  await page.mouse.move(first.x + 5, first.y + 10, { steps: 6 })
  await page.mouse.up()
  if (!(await page.locator('.term-tab').first().textContent()).includes('vps-ovh')) failures.push('dragging a tab did not reorder the tabs')
  await shot('11d-tabs-reordered')
  // A middle click on a tab closes it.
  await page.locator('nav, .sidebar').getByText('Terminaux').first().click().catch(() => {})
  const tabsBefore = await page.locator('.term-tab').count()
  await page.locator('.term-tab').first().click({ button: 'middle' })
  if ((await page.locator('.term-tab').count()) !== tabsBefore - 1) failures.push('a middle click did not close the tab')
  while (await page.getByTitle('Fermer l’onglet').count()) await page.getByTitle('Fermer l’onglet').first().click()
  if (await page.locator('.term-frame').count()) failures.push('closing the tabs left terminals')
  await page.locator('.nav-item', { hasText: 'Atelier' }).click()

  await page.locator('.nav-item.sub', { hasText: 'default' }).first().click()
  await page.getByText('Refactor du parser').waitFor()
  await page.getByText('Opus 5.5 · effort très élevé').waitFor()
  await shot('04-sessions')
  await page.locator('.model-line').getByRole('button', { name: 'modifier' }).click()
  await page.getByLabel('Modèle').selectOption('claude-fable-5-2[1m]')
  await page.getByLabel('Effort').selectOption('max')
  await shot('04c-model-edit')
  await page.locator('.model-line').getByRole('button', { name: 'Enregistrer' }).click()
  await page.getByText('Fable 5.2 · contexte 1M · effort maximum').waitFor()

  // Claude's activity, from the hooks: "Refactor du parser" is done after a few looks.
  await page.getByText('Suivi de Claude :').waitFor()
  await page.locator('tr', { hasText: 'Plan.md listing' }).getByText('Claude travaille').waitFor()
  await page.locator('tr', { hasText: 'Refactor du parser' }).locator('.badge.done').waitFor({ timeout: 30_000 })
  await page.locator('.nav-item.sub .count.attention').first().waitFor()
  if (!(await page.title()).startsWith('(')) failures.push('no count in the window title when a session waits')
  await shot('04d-activity')

  await page.locator('tr', { hasText: 'Refactor du parser' }).getByRole('button', { name: /^Redémarrer/ }).hover()
  await page.locator('.tooltip').waitFor()
  await shot('04b-tooltip')
  await page.mouse.move(5, 400)

  await page.locator('tr', { hasText: 'Plan.md listing' }).click({ button: 'right', position: { x: 60, y: 12 } })
  await shot('05-menu-session')
  await page.keyboard.press('Escape')

  await page.locator('tr', { hasText: 'Refactor du parser' }).getByRole('button', { name: /^Fenêtre/ }).click()
  await page.locator('.terminal pre').waitFor()
  await page.waitForTimeout(400)
  await shot('06-window')
  // The server's own colors (Claude Manager's server), not guessed ones.
  const colored = await page.locator('.terminal').evaluate((box) => ({
    styled: box.querySelectorAll('.tl span[style]').length,
    guessed: box.querySelectorAll('.tl-user, .tl-prompt, .tl-tool').length,
    escapes: box.textContent.includes('\x1b'),
    history: box.textContent.includes('Ligne 1 de l’historique'),
  }))
  console.log('terminal colors:', colored)
  if (colored.styled === 0 || colored.guessed > 0 || colored.escapes || !colored.history)
    failures.push('terminal not in its own colors: ' + JSON.stringify(colored))
  // Scrolling up pauses the screen; back down follows it again.
  await page.locator('.terminal').evaluate((box) => {
    box.scrollTop = 0
  })
  await page.getByText('Historique : l’écran est en pause').waitFor()
  await shot('06b-window-history')
  await page.getByRole('button', { name: 'revenir en bas' }).click()
  await page.getByText('Historique : l’écran est en pause').waitFor({ state: 'detached' })
  const fit = await page.locator('.terminal').evaluate((box) => ({
    fitsWidth: box.scrollWidth <= box.clientWidth + 1,
    atBottom: Math.abs(box.scrollHeight - box.clientHeight - box.scrollTop) <= 2,
    fontSize: getComputedStyle(box.querySelector('pre')).fontSize,
  }))
  console.log('terminal 1280×820:', fit)
  if (!fit.fitsWidth) failures.push('terminal wider than its box at 1280×820')
  if (!fit.atBottom) failures.push('terminal not scrolled to the bottom at 1280×820')

  await page.locator('.terminal').click({ button: 'right', position: { x: 200, y: 200 } })
  await shot('07-menu-terminal')
  await page.keyboard.press('Escape')

  await page.setViewportSize({ width: 900, height: 560 })
  await page.waitForTimeout(400)
  await shot('08-window-small')
  const small = await page.locator('.terminal').evaluate((box) => ({
    atBottom: Math.abs(box.scrollHeight - box.clientHeight - box.scrollTop) <= 2,
    fontSize: getComputedStyle(box.querySelector('pre')).fontSize,
  }))
  console.log('terminal 900×560:', small)
  if (!small.atBottom) failures.push('terminal not scrolled to the bottom at 900×560')
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.getByRole('button', { name: 'Fermer' }).click()

  await page.locator('tr', { hasText: 'Plan.md listing' }).getByRole('button', { name: /^SSH/ }).waitFor()
  await page.locator('tr', { hasText: 'Refactor du parser' }).getByRole('button', { name: /^SSH/ }).waitFor()

  await page.locator('.nav-item', { hasText: 'Usage' }).click()
  await page.locator('.tile-value').first().waitFor()
  await page.locator('.callout', { hasText: 'vps-ovh' }).first().waitFor()
  await page.locator('.limit-card', { hasText: 'Session en cours (5 h)' }).waitFor()
  await shot('13a-limits')
  await page.locator('.bar-track').nth(5).hover()
  await shot('13-usage')
  await page.locator('.segmented button', { hasText: '30 jours' }).click()
  await page.waitForTimeout(500)
  await shot('14-usage-30')

  await page.locator('.nav-item', { hasText: 'Remote Control' }).click()
  await page.locator('tr.clickable', { hasText: 'Refactor du parser' }).locator('strong').first().click()
  await page.locator('.terminal').waitFor()
  await shot('15-overview-click')
  await page.keyboard.press('Escape')
  await page.locator('.terminal').waitFor({ state: 'detached', timeout: 5000 }).catch(async () => {
    await page.getByRole('button', { name: /fermer|✕/i }).first().click()
  })

  await page.keyboard.press('Control+k')
  await page.locator('.palette input').fill('refactor')
  await page.locator('.palette-list li.active', { hasText: 'Refactor du parser' }).waitFor()
  await shot('16-palette')
  await page.keyboard.press('Enter')
  await page.locator('.terminal').waitFor()
  await page.getByRole('button', { name: 'Fermer' }).click()
  await page.keyboard.press('Control+k')
  await page.locator('.palette input').fill('param')
  await page.keyboard.press('Enter')

  await page.getByRole('heading', { name: 'Paramètres' }).waitFor()
  await shot('10-settings')

  // Tailscale's rules: a bad token, then the demo one, the changes, applied.
  await page.getByRole('button', { name: 'Configurer…' }).click()
  await page.getByLabel('Jeton d’API Tailscale').fill('jeton-faux')
  await page.getByRole('button', { name: 'Préparer' }).click()
  await page.getByText('Tailscale refuse ce jeton').waitFor()
  await page.getByLabel('Jeton d’API Tailscale').fill('jeton-de-demo')
  await page.getByRole('button', { name: 'Préparer' }).click()
  await page.getByText('Vérifiée par Tailscale.').waitFor()
  if (!(await page.locator('label', { hasText: 'Atelier' }).locator('input').isChecked())) failures.push('Atelier not preselected for tag:claude-host')
  if (await page.locator('label', { hasText: 'vps-ovh' }).locator('input').isEnabled()) failures.push('vps-ovh is not in the tailnet, yet can be tagged')
  await page.getByRole('button', { name: /la politique, avant → après/ }).click()
  await shot('10c-tailscale')
  await page.getByRole('button', { name: 'Appliquer', exact: true }).click()
  await page.getByText('Règles appliquées.').waitFor()
  await page.getByText('Machines taguées : Atelier.').waitFor()
  await shot('10d-tailscale-done')
  await page.getByText('Fermer', { exact: true }).click()
  await page.getByText('Raccourcis clavier').scrollIntoViewIfNeeded()
  await shot('10b-settings-shortcuts')
  await page.locator('.segmented button', { hasText: 'Sombre' }).click()
  await page.waitForTimeout(300)
  await shot('11-settings-dark')
  await page.locator('.nav-item.sub', { hasText: 'default' }).first().click()
  await page.getByText('Refactor du parser').waitFor()
  await shot('12-sessions-dark')
  await page.locator('.nav-item', { hasText: 'Paramètres' }).click()
  await page.locator('.segmented button', { hasText: 'Clair' }).click()

  await page.getByRole('button', { name: '+ Appairer une machine' }).click()
  await page.locator('textarea').fill('du texte dans le champ')
  await page.locator('textarea').selectText()
  await page.locator('textarea').click({ button: 'right' })
  await shot('09-menu-field')
  await page.keyboard.press('Escape')

  // Pairing through an SSH tunnel: it asks where ssh goes, and checks it.
  await page.getByText('Par un tunnel SSH').click()
  const sshField = page.getByPlaceholder(/utilisateur@machine/)
  await sshField.fill('claude@atelier; rm')
  await page.getByText('Forme attendue').waitFor()
  await sshField.fill('claude@192.168.1.20')
  if (await page.getByText('Forme attendue').count()) failures.push('a plain user@IP is refused')
  await shot('09b-pair-ssh')
  await page.getByText('Par un tunnel SSH').click()

  // The tailnet's machines: paired, with a server (code over ssh), without.
  await page.getByRole('button', { name: 'Chercher dans mon Tailnet…' }).click()
  await page.getByText('appairée : Atelier').waitFor()
  await page.locator('tr', { hasText: 'raspberry' }).getByText('pas de serveur').waitFor()
  if (await page.locator('tr', { hasText: 'phone' }).count()) failures.push('a phone is listed among the machines')
  await page.locator('tr', { hasText: 'nas' }).getByRole('button', { name: 'Obtenir le code par SSH' }).click()
  await page.getByText(/Empreinte du certificat/).waitFor()
  if (!(await page.locator('textarea').inputValue()).startsWith('aip1.')) failures.push('the code fetched over ssh is not in the field')
  await shot('09c-pair-tailnet')

  // This PC's WSL: install in one distribution, pair with the other in one click.
  await page.locator('tr', { hasText: 'Debian' }).getByRole('button', { name: 'Installer le serveur' }).click()
  await page.getByText('Une console travaille').waitFor()
  await page.locator('tr', { hasText: 'Debian' }).getByRole('button', { name: 'Appairer' }).waitFor({ timeout: 10_000 })
  await page.getByRole('button', { name: 'Nouvelle distribution pour Claude…' }).click()
  const folder = page.getByLabel('Dossier de la distribution')
  await page.waitForFunction(() => [...document.querySelectorAll('label input')].some((input) => input.value.includes('ClaudeManager\\wsl')))
  await page.getByLabel('Nom de la distribution').fill('cm-test')
  await folder.fill('D:\\WSL\\cm-test')
  await shot('09d-pair-wsl')
  await page.getByRole('button', { name: 'Créer', exact: true }).click()
  await page.locator('tr', { hasText: 'cm-test' }).getByRole('button', { name: 'Installer le serveur' }).waitFor()
  await page.locator('tr', { hasText: 'Ubuntu-22.04' }).getByRole('button', { name: 'Appairer' }).click()
  await page.getByRole('heading', { name: 'Ubuntu-22.04 (WSL)' }).waitFor()
  await page.getByText('WSL : Ubuntu-22.04').waitFor()
  await shot('09e-wsl-host')
} finally {
  await browser.close()
  vite.kill()
}

if (failures.length) {
  console.error(`\n${failures.length} problème(s) :\n- ${failures.join('\n- ')}`)
  process.exit(1)
}
console.log('\nOK')

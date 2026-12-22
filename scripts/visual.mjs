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
  if (await page.getByText('À voir').count()) failures.push('the dashboard still has an « À voir » block')
  // By machine: a card per machine, its badges in its title. By Claude account: the machine on each line.
  await page.locator('.card h3', { hasText: 'Atelier' }).locator('.badge-link', { hasText: 'màj serveur' }).waitFor()
  // The dashboard's sessions have the same actions as the account page's.
  for (const name of ['Arrêter', 'Renommer'])
    if (!(await page.locator('.main tr').first().getByRole('button', { name }).count())) failures.push(`no « ${name} » on the dashboard's sessions`)
  await page.getByRole('button', { name: 'Par compte Claude' }).click()
  await page.locator('.meta-line', { hasText: 'Atelier' }).first().locator('.badge-link', { hasText: 'màj serveur' }).waitFor()
  await shot('01a-dashboard-by-account')
  await page.getByRole('button', { name: 'Par machine' }).click()
  await page.locator('.card h3', { hasText: 'Atelier' }).waitFor()
  // A session's terminal button goes back to its tab; the menu still opens a new one.
  const sessionRow = () => page.locator('tr', { hasText: 'Refactor du parser' })
  const terminalButton = () => sessionRow().getByRole('button', { name: /^Terminal :/ })
  await terminalButton().click()
  await page.locator('.term-tab').first().waitFor()
  await page.locator('.nav-item', { hasText: 'Tableau de bord' }).click()
  await terminalButton().click()
  if ((await page.locator('.term-tab').count()) !== 1) failures.push('the terminal button opened a second tab on the same session')
  await page.locator('.nav-item', { hasText: 'Tableau de bord' }).click()
  await sessionRow().locator('strong').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Ouvrir un nouveau terminal' }).click()
  if ((await page.locator('.term-tab').count()) !== 2) failures.push('« Ouvrir un nouveau terminal » did not open a second tab')
  // Claude finishes there while another page is shown: its row blinks (it has a tab), until the tab is looked at.
  await page.locator('.nav-item', { hasText: 'Tableau de bord' }).click()
  await page.locator('tr.blink', { hasText: 'Refactor du parser' }).waitFor({ timeout: 45_000 })
  if (await page.locator('tr.blink', { hasText: 'Plan.md listing' }).count()) failures.push('a session without a tab blinks on the dashboard')
  await shot('01c-dashboard-blink')
  await page.locator('.nav-item', { hasText: 'Terminaux' }).click()
  await page.locator('.term-tab.blink').waitFor({ state: 'detached', timeout: 5000 }).catch(() => failures.push('the tab still blinks once looked at'))
  await page.locator('.nav-item', { hasText: 'Tableau de bord' }).click()
  if (await page.locator('tr.blink').count()) failures.push('the dashboard row still blinks once its tab was looked at')
  await page.locator('.nav-item', { hasText: 'Terminaux' }).click()
  while (await page.getByTitle('Fermer l’onglet').count()) await page.getByTitle('Fermer l’onglet').first().click()
  await page.locator('.nav-item', { hasText: 'Tableau de bord' }).click()
  await page.locator('.nav-item', { hasText: 'Atelier' }).locator('.badge-link', { hasText: 'màj serveur' }).click()
  await page.locator('#host-machine.flash').getByRole('button', { name: /Mettre à jour le serveur/ }).waitFor()
  await shot('01b-badge-update')
  await page.getByRole('button', { name: 'Désinstaller le serveur de cette machine…' }).click()
  await page.locator('.dialog-body', { hasText: 'Non par défaut' }).locator('button[type=submit]', { hasText: 'Désinstaller' }).click()
  await page.getByRole('button', { name: 'retirer Atelier de l’app' }).waitFor()
  await page.locator('.nav-item', { hasText: 'Tableau de bord' }).click()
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
  await page.locator('#host-machine').getByRole('button', { name: /Mettre à jour le serveur/ }).click()
  await page.locator('.dialog-body button[type=submit]').click()
  await page.getByText('Serveur mis à jour : 0.11.0-cm.4.').waitFor()
  if (await page.getByText('PC qui pilotent cette machine').count()) failures.push('an old server shows the PC list')
  await page.locator('.nav-item', { hasText: 'Atelier' }).click()
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.evaluate(() => window.scrollTo(0, 0))

  await page.locator('.nav-item', { hasText: 'Atelier' }).click({ button: 'right' })
  await shot('03-menu-host')
  await page.keyboard.press('Escape')

  // A machine's icon, chosen in the sidebar: the row doesn't open, the other machines' icons are marked.
  const vpsRow = page.locator('.nav-item', { hasText: 'vps-ovh' })
  await vpsRow.getByRole('button', { name: 'Changer l’icône' }).click()
  const iconGrid = page.getByRole('dialog', { name: 'Icône pour vps-ovh' })
  await iconGrid.waitFor()
  if ((await iconGrid.getByRole('button').count()) < 30) failures.push('fewer than 30 icons to choose from')
  if (!(await iconGrid.locator('.icon-choice.worn').count())) failures.push('Atelier’s icon is not marked as taken')
  await shot('17a-icon-popover')
  await iconGrid.getByRole('button', { name: 'Fusée' }).click()
  await iconGrid.waitFor({ state: 'detached' })
  await vpsRow.locator('[data-icon="rocket"]').waitFor()
  if (await page.getByRole('heading', { name: 'vps-ovh' }).count()) failures.push('choosing an icon in the sidebar opened the machine')
  // The keyboard: Enter opens it, Escape closes it.
  await vpsRow.getByRole('button', { name: 'Changer l’icône' }).focus()
  await page.keyboard.press('Enter')
  await iconGrid.waitFor()
  await page.keyboard.press('Escape')
  await iconGrid.waitFor({ state: 'detached' })
  // An account's color, from its square in the sidebar: a preset, a code, the hue bar, the square. Ours, no system picker.
  const workRow = page.locator('.nav-item.sub', { hasText: 'work' })
  const workColor = () => workRow.locator('.color-chooser').evaluate((square) => getComputedStyle(square).backgroundColor)
  const rgb = (hex) => `rgb(${[1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(', ')})`
  const workColorIs = async (hex, what) => {
    for (let i = 0; i < 40 && (await workColor()) !== rgb(hex); i++) await page.waitForTimeout(50)
    if ((await workColor()) !== rgb(hex)) failures.push(`${what}: the account is ${await workColor()}, not ${hex}`)
  }
  await workRow.getByRole('button', { name: 'Changer la couleur' }).click()
  const colorGrid = page.getByRole('dialog', { name: 'Couleur du compte' })
  await colorGrid.getByRole('slider', { name: 'Teinte' }).waitFor()
  if (await page.locator('input[type=color]').count()) failures.push('the system color picker is still offered')
  await shot('17b-color-popover')
  await colorGrid.getByRole('button', { name: 'Émeraude' }).click()
  await colorGrid.waitFor({ state: 'detached' })
  await workColorIs('#10b981', 'a preset')
  if (await page.locator('.page-head h1', { hasText: 'work' }).count()) failures.push('choosing a color in the sidebar opened the account')
  await workRow.getByRole('button', { name: 'Changer la couleur' }).click()
  const hexField = colorGrid.getByLabel('Code de la couleur')
  await hexField.fill('#12345')
  if ((await hexField.getAttribute('aria-invalid')) !== 'true' || (await colorGrid.getByRole('button', { name: 'Appliquer' }).isEnabled()))
    failures.push('a half-typed color code is taken')
  await hexField.fill('#123456')
  await hexField.press('Enter')
  await workColorIs('#123456', 'a typed code')
  // The arrows move the hue, saved when the key goes up; a click in the square, when the pointer does.
  await colorGrid.getByRole('slider', { name: 'Teinte' }).focus()
  await page.keyboard.press('Shift+ArrowRight')
  const afterKey = await hexField.inputValue()
  if (afterKey === '#123456') failures.push('the arrow key did not move the hue')
  await workColorIs(afterKey, 'the hue bar')
  const square = await colorGrid.getByRole('slider', { name: 'Saturation et luminosité' }).boundingBox()
  await page.mouse.click(square.x + square.width - 2, square.y + 2)
  const afterClick = await hexField.inputValue()
  if (afterClick === afterKey) failures.push('a click in the square did not change the color')
  await workColorIs(afterClick, 'the square')
  await page.keyboard.press('Escape')
  await colorGrid.waitFor({ state: 'detached' })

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
  await page.locator('.nav-item', { hasText: 'Tableau de bord' }).click()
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
  // Its machine's icon, drawn in that color; a shell's in gray, and no color squares left.
  if (!(await page.locator('.term-bar .host-icon.colored[data-icon="cpu"]').count())) failures.push('the session pane’s icon is not in its account color')
  if (!(await page.locator('.term-bar .host-icon:not(.colored)').count())) failures.push('a shell pane’s icon is colored')
  if (await page.locator('.term-tab .swatch, .term-bar .swatch').count()) failures.push('color squares are still on the terminals')
  // The new terminal menu, really on screen (the tab bar cuts off what overflows it), opens a tab.
  await page.getByTitle('Nouveau terminal').click()
  const addMenu = page.locator('.term-add-menu')
  await addMenu.waitFor()
  const onScreen = await addMenu.getByRole('button').first().evaluate((button) => {
    const rect = button.getBoundingClientRect()
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    return rect.width > 0 && rect.height > 0 && Boolean(hit && button.contains(hit))
  })
  if (!onScreen) failures.push('the new terminal menu is hidden or cut off')
  const tabsBeforeAdd = await page.locator('.term-tab').count()
  await addMenu.getByRole('button', { name: 'vps-ovh', exact: true }).click()
  if ((await page.locator('.term-tab').count()) !== tabsBeforeAdd + 1) failures.push('choosing a machine in the menu did not open a tab')
  // Each tab wears its machine's icon: the one just chosen for vps-ovh.
  if (!(await page.locator('.term-tab', { hasText: 'vps-ovh' }).locator('[data-icon="rocket"]').count()))
    failures.push('the vps-ovh tab does not show its machine’s icon')
  if (!(await page.locator('.term-tab', { hasText: 'atelier' }).first().locator('[data-icon="cpu"]').count()))
    failures.push('the Atelier tab does not show its machine’s icon')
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
  // The account page's square opens the same colors.
  await page.locator('.page-head h1').getByRole('button', { name: 'Changer la couleur' }).click()
  await page.getByRole('dialog', { name: 'Couleur du compte' }).getByRole('slider', { name: 'Teinte' }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog', { name: 'Couleur du compte' }).waitFor({ state: 'detached' })
  await page.locator('.model-line').getByRole('button', { name: 'modifier' }).click()
  await page.getByLabel('Modèle').selectOption('fable[1m]')
  await page.getByLabel('Effort').selectOption('max')
  await shot('04c-model-edit')
  await page.locator('.model-line').getByRole('button', { name: 'Enregistrer' }).click()
  await page.getByText('Fable · dernière version · contexte 1M · effort maximum').waitFor()
  // « Autre modèle… » pins one version, by its id.
  await page.locator('.model-line').getByRole('button', { name: 'modifier' }).click()
  await page.getByLabel('Modèle').selectOption('…')
  const modelId = page.getByRole('dialog').getByRole('textbox')
  await modelId.fill('claude-opus-5-6')
  await shot('04d-model-other')
  await modelId.press('Enter')
  await page.locator('.model-line').getByRole('button', { name: 'Enregistrer' }).click()
  await page.getByText('Opus 5.6 · effort maximum').waitFor()

  // Claude's activity: "Refactor du parser" is done after a few looks. No install line any more.
  if (await page.getByText('Suivi de Claude :').count()) failures.push('the account page still offers to install the follow hooks')
  await page.locator('tr', { hasText: 'Plan.md listing' }).getByText('Claude travaille').waitFor()
  await page.locator('tr', { hasText: 'Refactor du parser' }).locator('.badge.done').waitFor({ timeout: 60_000 })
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

  await page.locator('tr', { hasText: 'Plan.md listing' }).getByRole('button', { name: /^(SSH|Terminal) :/ }).waitFor()
  await page.locator('tr', { hasText: 'Refactor du parser' }).getByRole('button', { name: /^(SSH|Terminal) :/ }).waitFor()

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

  await page.locator('.nav-item', { hasText: 'Tableau de bord' }).click()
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

  // A session moves to another account of its machine, from its row's button.
  await page.keyboard.press('Escape')
  await page.locator('.nav-item.sub', { hasText: 'default' }).first().click()
  await page.getByRole('button', { name: 'Transférer vers un autre compte de la machine' }).first().click()
  await page.getByRole('menuitem', { name: 'Vers « work »' }).click()
  await page.locator('.dialog-body').getByRole('button', { name: 'Transférer' }).click()
  await page.waitForTimeout(500)
  if (await page.locator('.error', { hasText: /transf/i }).count()) failures.push('the transfer failed')
  await shot('19-transfer')

  // Closed and opened again: the page and the terminals' tabs come back, connected again.
  await page.keyboard.press('Escape')
  await page.locator('.nav-item', { hasText: 'vps-ovh' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: /^Terminal( SSH)?$/ }).click()
  await page.getByTitle('Partager à droite').first().click()
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('.nav-item.active', { hasText: 'Terminaux' }).waitFor({ timeout: 60_000 })
  await page.locator('.term-pane').getByText('alex@vps-ovh:~$').first().waitFor()
  if ((await page.locator('.term-frame').count()) !== 2) failures.push('the split terminals did not come back after a restart')
  await shot('18-restored')
  // Back in the app with a click beside the terminal (the tab bar's empty space): the keyboard is the terminal's.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  const tabBar = await page.locator('.term-tabs').boundingBox()
  await page.mouse.click(tabBar.x + tabBar.width - 20, tabBar.y + tabBar.height / 2)
  await page.waitForTimeout(100)
  if (!(await page.evaluate(() => Boolean(document.activeElement?.closest('.term-pane')))))
    failures.push('a click beside the terminal on coming back left the keyboard elsewhere')

  // A note: its own tab, typed in, kept across a restart; then dropped into the terminals' tab.
  await page.getByTitle('Nouveau terminal ou note').click()
  await page.locator('.term-add-menu').getByRole('button', { name: 'Note' }).click()
  const note = page.locator('.note-pane textarea')
  await note.waitFor()
  await note.fill('à faire : relancer le build')
  await page.waitForTimeout(900)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('.note-pane textarea').waitFor({ timeout: 60_000 })
  await page.locator('.term-tab', { hasText: 'Note' }).click()
  if ((await page.locator('.note-pane textarea').inputValue()) !== 'à faire : relancer le build') failures.push('the note was not kept across a restart')
  await shot('20-note')
  const noteTab = await page.locator('.term-tab', { hasText: 'Note' }).boundingBox()
  const shellTab = await page.locator('.term-tab').first().boundingBox()
  await page.mouse.move(noteTab.x + 20, noteTab.y + 10)
  await page.mouse.down()
  await page.mouse.move(noteTab.x + 40, noteTab.y + 12, { steps: 3 })
  await page.mouse.move(shellTab.x + shellTab.width / 2, shellTab.y + 10, { steps: 6 })
  await page.mouse.up()
  if ((await page.locator('.term-tab').count()) !== 1) failures.push('dropping a tab into another did not merge them')
  if ((await page.locator('.term-tab-body:not([hidden]) .term-frame').count()) !== 3) failures.push('the merged tab does not hold the note and both terminals')
  await shot('21-tab-merged')
  // Renamed by a double click.
  await page.locator('.term-tab').first().dblclick()
  await page.locator('.dialog-body input').fill('Build')
  await page.keyboard.press('Enter')
  if (!(await page.locator('.term-tab').first().textContent()).includes('Build')) failures.push('renaming a tab did not change its name')

  // A port forward to vps-ovh: added (and started), stopped, started again, removed.
  await page.locator('.nav-item', { hasText: 'vps-ovh' }).click()
  const forwards = page.locator('#host-forwards')
  await forwards.getByRole('button', { name: '+ Ajouter' }).click()
  await forwards.getByLabel('Port de la machine').fill('3000')
  await forwards.getByRole('button', { name: 'Ajouter', exact: true }).click()
  const forward = forwards.locator('tr[data-forward="3000"]')
  await forward.getByText('active').waitFor()
  await shot('23-port-forward')
  await forward.getByRole('button', { name: 'Arrêter' }).click()
  await forward.getByText('arrêtée').waitFor()
  await forward.getByRole('button', { name: 'Retirer' }).click()
  await forwards.getByText('Aucune.').waitFor()

  // The machine's files, in a tab: its home, a folder, a download.
  await page.locator('.page-head').getByRole('button', { name: 'Fichiers' }).click()
  await page.locator('.files-row[data-name="projets"]').waitFor()
  if ((await page.locator('.files-path').inputValue()) !== '/home/alex') failures.push('the files did not open in the home folder')
  await page.locator('.files-row[data-name="projets"]').click()
  await page.locator('.files-row[data-name="parser"]').waitFor()
  await shot('24-files')
  await page.locator('.files-row[data-name="notes-reunion.md"]').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Télécharger…' }).click()
  await page.locator('.files-transfer.done', { hasText: 'Terminé' }).waitFor()
  // Beside a terminal, from its bar's folder icon.
  await page.locator('.term-tab').first().click()
  await page.locator('.term-tab-body:not([hidden]) .term-frame').first().getByTitle(/fichiers/i).click()
  if ((await page.locator('.term-tab-body:not([hidden]) .files-row').count()) === 0) failures.push('the files did not open beside the terminal')

  // The sidebar reduced to its icons: still goes everywhere.
  await page.getByRole('button', { name: 'Réduire la barre' }).click()
  if (await page.locator('.sidebar .label:visible').count()) failures.push('the reduced sidebar still shows text')
  await page.locator('.sidebar .nav-item', { has: page.locator('svg') }).nth(1).click()
  await page.getByRole('heading', { name: 'Usage' }).waitFor()
  await shot('22-sidebar-collapsed')
  await page.getByRole('button', { name: 'Déplier la barre' }).click()
} finally {
  await browser.close()
  vite.kill()
}

if (failures.length) {
  console.error(`\n${failures.length} problème(s) :\n- ${failures.join('\n- ')}`)
  process.exit(1)
}
console.log('\nOK')

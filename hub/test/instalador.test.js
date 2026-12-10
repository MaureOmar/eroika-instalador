'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const INSTALL_DIR = path.join(__dirname, '..', 'install', 'linux')
const INSTALLER = path.join(INSTALL_DIR, 'instalar.sh')
const UNINSTALLER = path.join(INSTALL_DIR, 'desinstalar.sh')
const LAUNCHER = path.join(INSTALL_DIR, 'eroika-launcher.sh')
const DESKTOP = path.join(INSTALL_DIR, 'eroika.desktop')
const RECOVER = path.join(INSTALL_DIR, 'eroika-printer-recover.sh')
const RECOVER_UNIT = path.join(INSTALL_DIR, 'eroika-printer-recover.service')
const SETUP_PRINTER = path.join(__dirname, '..', 'Scripts', 'setup-impresora.sh')

function run(command, args, options = {}) {
  return spawnSync(command, args, { encoding: 'utf8', ...options })
}

function heredocBody(source, marker) {
  const lines = source.split('\n')
  const start = lines.findIndex((line) => line.includes(marker))
  assert.notEqual(start, -1, `no se encontró el heredoc con ${marker}`)
  const end = lines.indexOf('EOF', start + 1)
  assert.notEqual(end, -1, `el heredoc con ${marker} no tiene terminador EOF`)
  return lines.slice(start + 1, end).join('\n')
}

function render(template, values) {
  return template.replace(/\$\{(\w+)\}/g, (match, key) => (key in values ? values[key] : match))
}

test('los scripts del instalador tienen sintaxis válida', () => {
  for (const script of [INSTALLER, UNINSTALLER, LAUNCHER, RECOVER, SETUP_PRINTER]) {
    const result = run('bash', ['-n', script])
    assert.equal(result.status, 0, `${path.basename(script)}: ${result.stderr}`)
  }
})

test('el instalador define todas sus funciones al cargarse', () => {
  const result = run('bash', ['-c', `source "${INSTALLER}"; declare -F`])
  assert.equal(result.status, 0, result.stderr)
  const expected = [
    'detect_sources',
    'detect_lts_version',
    'install_node',
    'install_printer_recovery',
    'install_group_and_udev',
    'install_hub',
    'build_app',
    'install_service',
    'install_desktop',
    'print_status',
    'verify',
    'main'
  ]
  for (const name of expected) {
    assert.ok(result.stdout.includes(name), `falta la función ${name} en el instalador`)
  }
})

test('el instalador no ejecuta nada al ser cargado', () => {
  const result = run('bash', ['-c', `source "${INSTALLER}"`], { env: { PATH: process.env.PATH } })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), '')
})

test('la unidad systemd generada es válida y fija la impresión oficial', () => {
  const source = fs.readFileSync(INSTALLER, 'utf8')
  const template = heredocBody(source, 'cat > "$unit" <<EOF')
  const unit = render(template, {
    TARGET_USER: 'omar',
    PRINT_GROUP: 'eroika',
    INSTALL_ROOT: '/opt/eroika',
    HUB_PORT: '8787',
    SETTLE_MS: '400',
    PRINTER_VENDOR_ID: '0483',
    PRINTER_PRODUCT_ID: '5743',
    NODE_BIN: process.execPath,
    app_dir: '/opt/eroika/caja',
    stock_dir: '/opt/eroika/stock'
  })

  assert.ok(unit.includes('Environment=EROIKA_PRINTER_TRANSPORT=local'), 'el servicio debe usar el transporte USB local')
  assert.ok(unit.includes('Environment=EROIKA_PRINTER_SETTLE_MS=400'), 'la espera oficial es 400 ms')
  assert.ok(unit.includes('Environment=EROIKA_PRINTER_VENDOR_ID=0483'))
  assert.ok(unit.includes('Environment=EROIKA_PRINTER_PRODUCT_ID=5743'))
  assert.ok(unit.includes('SupplementaryGroups=eroika'), 'el servicio necesita el grupo de la impresora')
  assert.ok(unit.includes('WantedBy=multi-user.target'), 'el servicio debe arrancar al encender la compu')
  assert.ok(unit.includes('User=omar'))
  assert.ok(!/Environment=.*CUPS/i.test(unit), 'no debe haber variables de CUPS en el servicio')

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eroika-unit-'))
  const unitPath = path.join(directory, 'eroika-hub.service')
  fs.writeFileSync(unitPath, `${unit}\n`)
  const verify = run('systemd-analyze', ['verify', unitPath])
  assert.equal(verify.status, 0, verify.stderr || verify.stdout)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('la regla udev de la impresora es válida', () => {
  const source = fs.readFileSync(INSTALLER, 'utf8')
  const template = heredocBody(source, '99-eroika-printer.rules <<EOF')
  const rules = render(template, {
    PRINTER_VENDOR_ID: '0483',
    PRINTER_PRODUCT_ID: '5743',
    PRINT_GROUP: 'lp'
  })

  assert.ok(rules.includes('ATTR{idVendor}=="0483"'))
  assert.ok(rules.includes('ATTR{idProduct}=="5743"'))
  assert.ok(rules.includes('MODE="0660"'))
  assert.ok(
    rules.includes('ENV{SYSTEMD_WANTS}="eroika-printer-recover.service"'),
    'la regla debe disparar la reconexión automática de la impresora'
  )

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eroika-udev-'))
  const rulesPath = path.join(directory, '99-eroika-printer.rules')
  fs.writeFileSync(rulesPath, `${rules}\n`)
  const verify = run('udevadm', ['verify', rulesPath])
  assert.equal(verify.status, 0, verify.stderr || verify.stdout)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('el instalador deja lista la reconexión automática de la impresora', () => {
  const source = fs.readFileSync(INSTALLER, 'utf8')

  assert.ok(
    source.includes('install -m 0755 "$SCRIPT_DIR/eroika-printer-recover.sh" /usr/local/bin/eroika-printer-recover'),
    'el helper de reconexión debe quedar instalado'
  )
  assert.ok(
    source.includes('install -m 0644 "$SCRIPT_DIR/eroika-printer-recover.service" /etc/systemd/system/eroika-printer-recover.service'),
    'el servicio de reconexión debe quedar instalado'
  )

  const helper = fs.readFileSync(RECOVER, 'utf8')
  assert.ok(helper.includes('usbreset'), 'el helper debe reiniciar el puerto USB')
  assert.ok(helper.includes('/dev/usb/lp'), 'el helper debe esperar el nodo de impresión')
  assert.ok(helper.includes('MAX_ATTEMPTS'), 'el helper debe limitar los reintentos')

  const unit = fs.readFileSync(RECOVER_UNIT, 'utf8')
  assert.ok(unit.includes('ExecStart=/usr/local/bin/eroika-printer-recover'))
  assert.ok(unit.includes('Type=oneshot'))

  const uninstaller = fs.readFileSync(UNINSTALLER, 'utf8')
  assert.ok(uninstaller.includes('/etc/systemd/system/eroika-printer-recover.service'))
  assert.ok(uninstaller.includes('/usr/local/bin/eroika-printer-recover'))
})

test('el script de setup permite reconectar la impresora a mano', () => {
  const setup = fs.readFileSync(SETUP_PRINTER, 'utf8')

  assert.ok(setup.includes('reconectar|reconnect'), 'debe existir el comando reconectar')
  assert.ok(setup.includes('eroika-printer-recover.sh'), 'debe invocar el helper de reconexión')
  assert.ok(setup.includes('sudo'), 'la reconexión manual pide sudo')
})

test('el acceso directo de escritorio apunta al lanzador', () => {
  const desktop = fs.readFileSync(DESKTOP, 'utf8')
  assert.ok(desktop.includes('Type=Application'))
  assert.ok(desktop.includes('Exec=/usr/local/bin/eroika'))
  assert.ok(desktop.includes('Terminal=false'))

  const launcher = fs.readFileSync(LAUNCHER, 'utf8')
  assert.ok(launcher.includes('http://127.0.0.1:8787/'))
  assert.ok(launcher.includes('/api/health'))
})

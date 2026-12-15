// Scope the pinned upstream stdio server to the synthetic emulator only.
const {createRequire} = require('node:module')
const {execFileSync} = require('node:child_process')
const local = createRequire(process.env.GP_TOOLS + '/mobile-mcp/package.json')
const pkg = '@mobilenext/mobile-mcp'
if (local(pkg + '/package.json').version !== '1.0.22') throw Error('Unreviewed Mobile MCP')
const serial = 'emulator-5584'
function device() {
  const adb = (...args) => execFileSync(process.env.ANDROID_HOME + '/platform-tools/adb',
    ['-s', serial, ...args], {encoding:'utf8', timeout:5000}).trim()
  if (adb('shell','getprop','ro.boot.qemu.avd_name').split(/\r?\n/)[0] !== 'GeneralProject36' ||
      adb('shell','getprop','ro.build.version.sdk') !== '36') throw Error('Unexpected emulator')
  return [{deviceId:serial, deviceType:'emulator', version:'16', name:'GeneralProject36'}]
}
local(pkg + "/lib/logger.js").trace = () => {}
const android = local(pkg + '/lib/android.js').AndroidDeviceManager.prototype
android.getConnectedDevices = android.getConnectedDevicesWithDetails = device
const ios = local(pkg + '/lib/ios.js').IosManager.prototype
ios.listDevices = ios.listDevicesWithDetails = () => []
local(pkg + '/lib/mobilecli.js').Mobilecli.prototype.getDevices = () => ({status:'disabled'})
const allowed = new Set(['list_available_devices','get_screen_size','list_elements_on_screen',
  'take_screenshot','press_button','type_keys','click_on_screen_at_coordinates','swipe_on_screen']
  .map(tool => 'mobile_' + tool))
const server = local('@modelcontextprotocol/server').McpServer.prototype
const register = server.registerTool
server.registerTool = function (name, spec, run) {
  if (!allowed.has(name)) return
  return register.call(this, name, spec, (args, extra) => {
    device()
    if ((name !== 'mobile_list_available_devices' && args.device !== serial) ||
        (args.text !== undefined && !/^[a-zA-Z0-9 ./_:-]{1,128}$/.test(args.text)) ||
        (args.button !== undefined && !['HOME','BACK','ENTER','BACKSPACE'].includes(args.button)))
      throw Error('Only synthetic emulator input permitted')
    return run(args, extra)
  })
}
local('@modelcontextprotocol/server/stdio').serveStdio(local(pkg + '/lib/server.js').createMcpServer)

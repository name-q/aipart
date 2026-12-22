// 系统安全存储：macOS 钥匙串、Linux Secret Service（secret-tool）、Windows 凭据保管库。
// - 秘密只经标准输入传给系统工具，不出现在命令行参数里。
// - 系统安全存储不可用时只保存在当前进程内存中，进程结束即失效，绝不回退到明文文件。
// - AIPART_SECURE_STORE=off 可模拟不可用（用于核对降级行为）。
import { spawnSync } from 'node:child_process';

const service = 'aipart-platform';
const memory = new Map();

function run(cmd, args, input) {
  const result = spawnSync(cmd, args, {
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 10000,
    windowsHide: true,
  });
  return { ok: result.status === 0 && !result.error, out: result.stdout ?? '' };
}

// macOS：用 security -i 从标准输入读取命令，秘密不进入进程参数。
const quote = (text) => '"' + String(text).replace(/["\\]/g, '\\$&') + '"';

const macos = {
  available: () => run('security', ['list-keychains']).ok,
  get: (account) => {
    const r = run('security', ['find-generic-password', '-s', service, '-a', account, '-w']);
    return r.ok ? r.out.replace(/\n$/, '') : null;
  },
  set: (account, value) =>
    run(
      'security',
      ['-i'],
      `add-generic-password -U -s ${quote(service)} -a ${quote(account)} -w ${quote(value)}\n`,
    ).ok,
  delete: (account) => {
    run('security', ['delete-generic-password', '-s', service, '-a', account]);
  },
};

const linux = {
  available: () => run('secret-tool', ['--version']).ok && Boolean(process.env.DBUS_SESSION_BUS_ADDRESS),
  get: (account) => {
    const r = run('secret-tool', ['lookup', 'service', service, 'account', account]);
    return r.ok && r.out ? r.out.replace(/\n$/, '') : null;
  },
  set: (account, value) =>
    run('secret-tool', ['store', '--label', 'aipart Platform', 'service', service, 'account', account], value).ok,
  delete: (account) => {
    run('secret-tool', ['clear', 'service', service, 'account', account]);
  },
};

// Windows：PasswordVault，脚本与秘密都经标准输入传入。
const vault = (body) =>
  `$ErrorActionPreference='Stop';[void][Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime];$v=New-Object Windows.Security.Credentials.PasswordVault;${body}`;
const ps = (script, input = '') =>
  run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '-'], script + '\n' + input);
const windows = {
  available: () => ps(vault('exit 0')).ok,
  get: (account) => {
    const r = ps(
      vault(`try{$c=$v.Retrieve('${service}','${account}');$c.RetrievePassword();[Console]::Out.Write($c.Password)}catch{exit 1}`),
    );
    return r.ok && r.out ? r.out : null;
  },
  set: (account, value) =>
    ps(
      vault(`$p=[Console]::In.ReadLine();$v.Add((New-Object Windows.Security.Credentials.PasswordCredential('${service}','${account}',$p)))`),
      value,
    ).ok,
  delete: (account) => {
    ps(vault(`try{$v.Remove($v.Retrieve('${service}','${account}'))}catch{}`));
  },
};

const backends = { darwin: macos, linux, win32: windows };
let probed;

function backend() {
  if (process.env.AIPART_SECURE_STORE === 'off') return null;
  if (probed !== undefined) return probed;
  const candidate = backends[process.platform];
  probed = candidate?.available() ? candidate : null;
  return probed;
}

export const secureStoreAvailable = () => backend() !== null;

// 账号名只允许字母数字和 . _ - :，避免拼进系统工具命令时出问题。
const account = (key) => {
  if (!/^[\w.:-]{1,200}$/.test(key)) throw Error('invalid secure store key');
  return key;
};

export const secureStore = {
  get(key) {
    const name = account(key);
    const store = backend();
    if (!store) return memory.get(name) ?? null;
    return store.get(name) ?? memory.get(name) ?? null;
  },
  // 返回 'secure'（已存入系统安全存储）或 'memory'（只保留在当前进程）。
  set(key, value) {
    const name = account(key);
    const store = backend();
    if (store && store.set(name, value)) {
      memory.delete(name);
      return 'secure';
    }
    memory.set(name, value);
    return 'memory';
  },
  delete(key) {
    const name = account(key);
    memory.delete(name);
    backend()?.delete(name);
  },
};

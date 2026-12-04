const path = require('path');
const fs = require('fs');
const { SETTING_DEFAULTS, validateCustomArgs } = require('../../../public/setting-defaults');
const { escapeForCmd, cmdEscapePasses, powershellReparsesClaude, resolveWindowsClaude, SHIM_INVOCATION } = require('../../../claude-binary');

// --- Cross-platform shell resolution ---
const isWindows = process.platform === 'win32';

// Discover available shell profiles on this system.
// Returns an array of { id, name, path, args? } objects.
function discoverShellProfiles() {
  const profiles = [];

  if (isWindows) {
    const { execSync } = require('child_process');

    // CMD
    const comspec = process.env.COMSPEC || 'C:\\WINDOWS\\system32\\cmd.exe';
    if (fs.existsSync(comspec)) {
      profiles.push({ id: 'cmd', name: 'Command Prompt', path: comspec });
    }

    // PowerShell 7+ (pwsh)
    const pwshCandidates = [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe'),
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7-preview', 'pwsh.exe'),
    ];
    for (const p of pwshCandidates) {
      if (fs.existsSync(p)) {
        profiles.push({ id: 'pwsh', name: 'PowerShell 7', path: p });
        break;
      }
    }

    // Windows PowerShell 5.x
    const ps5 = path.join(process.env.SystemRoot || 'C:\\WINDOWS', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    if (fs.existsSync(ps5)) {
      profiles.push({ id: 'powershell', name: 'Windows PowerShell', path: ps5 });
    }

    // Git Bash
    const gitBashCandidates = [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Git', 'bin', 'bash.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Git', 'bin', 'bash.exe'),
    ];
    for (const p of gitBashCandidates) {
      if (p && fs.existsSync(p)) {
        profiles.push({ id: 'git-bash', name: 'Git Bash', path: p });
        break;
      }
    }

    // MSYS2
    if (fs.existsSync('C:\\msys64\\usr\\bin\\bash.exe')) {
      profiles.push({ id: 'msys2', name: 'MSYS2', path: 'C:\\msys64\\usr\\bin\\bash.exe' });
    }

    // WSL distributions
    try {
      const raw = execSync('wsl.exe --list --quiet', { timeout: 5000, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
      const distros = raw.replace(/\0/g, '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      for (const distro of distros) {
        profiles.push({ id: 'wsl:' + distro, name: 'WSL — ' + distro, path: 'wsl.exe', args: ['-d', distro] });
      }
    } catch {}
  } else {
    // macOS / Linux: read /etc/shells for the canonical list
    const seen = new Set();
    const shellNames = {
      'zsh': 'Zsh', 'bash': 'Bash', 'sh': 'POSIX Shell',
      'fish': 'Fish', 'nu': 'Nushell', 'pwsh': 'PowerShell',
      'dash': 'Dash', 'ksh': 'Korn Shell', 'tcsh': 'tcsh', 'csh': 'C Shell',
    };
    try {
      const lines = fs.readFileSync('/etc/shells', 'utf8').split('\n')
        .map(l => l.trim())
        .filter(l => l && !l.startsWith('#'));
      for (const shellPath of lines) {
        if (!fs.existsSync(shellPath)) continue;
        const base = path.basename(shellPath);
        // Deduplicate by basename (e.g. /bin/bash and /usr/bin/bash)
        if (seen.has(base)) continue;
        seen.add(base);
        const name = shellNames[base] || base;
        profiles.push({ id: base, name, path: shellPath });
      }
    } catch {
      // Fallback if /etc/shells is unreadable
      for (const [id, name, p] of [
        ['zsh', 'Zsh', '/bin/zsh'],
        ['bash', 'Bash', '/bin/bash'],
        ['sh', 'POSIX Shell', '/bin/sh'],
      ]) {
        if (fs.existsSync(p)) {
          profiles.push({ id, name, path: p });
        }
      }
    }
  }

  return profiles;
}

// Cache profiles (discovered once on startup, refreshed via IPC if needed)
let _shellProfiles = null;
function getShellProfiles() {
  if (!_shellProfiles) _shellProfiles = discoverShellProfiles();
  return _shellProfiles;
}

function resolveShell(profileId) {
  // If a profile is selected, use it
  if (profileId && profileId !== 'auto') {
    const profiles = getShellProfiles();
    const profile = profiles.find(p => p.id === profileId);
    if (profile && (profile.path === 'wsl.exe' || fs.existsSync(profile.path))) {
      return profile;
    }
  }

  // Auto: original detection logic
  // 1. Respect explicit SHELL env (set by Git Bash, MSYS2, WSL, etc.)
  if (process.env.SHELL && fs.existsSync(process.env.SHELL)) {
    return { id: 'auto', name: 'Auto', path: process.env.SHELL };
  }

  if (isWindows) {
    // 2. Look for Git Bash in common locations
    const candidates = [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Git', 'bin', 'bash.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Git', 'bin', 'bash.exe'),
      'C:\\msys64\\usr\\bin\\bash.exe',
    ];
    for (const c of candidates) {
      if (c && fs.existsSync(c)) return { id: 'auto', name: 'Auto', path: c };
    }
    // 3. Fall back to PowerShell / cmd
    return { id: 'auto', name: 'Auto', path: process.env.COMSPEC || 'powershell.exe' };
  }

  // Unix fallback chain
  for (const s of ['/bin/zsh', '/bin/bash', '/bin/sh']) {
    if (fs.existsSync(s)) return { id: 'auto', name: 'Auto', path: s };
  }
  return { id: 'auto', name: 'Auto', path: '/bin/sh' };
}

// Convert a Windows path to a WSL /mnt/ path
function windowsToWslPath(winPath) {
  if (!winPath) return winPath;
  // C:\Users\foo → /mnt/c/Users/foo
  const normalized = winPath.replace(/\\/g, '/');
  const match = normalized.match(/^([A-Za-z]):(\/.*)/);
  if (match) return '/mnt/' + match[1].toLowerCase() + match[2];
  return normalized;
}

function isWslShell(shellPath) {
  const base = path.basename(shellPath).toLowerCase();
  return base === 'wsl.exe' || base === 'wsl';
}

const psLiteral = text => "'" + text.replace(/['\u2018\u2019\u201A\u201B]/g, '$&$&') + "'";

// see .ai/contexts/trigger-watcher.md ("Naming a session through a trigger")
const PS_PREAMBLE = "function __switchboard_launch{$__sbCmd=$args[0];$args=@($args|Select-Object -Skip 1);"
  + "$c=Get-Command $__sbCmd -ErrorAction Stop|Select-Object -First 1;$f=$c.Source;$t='';"
  + "if($c.CommandType -eq 'ExternalScript'){"
  + "$a=Get-Command $__sbCmd -CommandType Application -ErrorAction SilentlyContinue|Where-Object{[IO.Path]::GetDirectoryName($_.Source) -eq [IO.Path]::GetDirectoryName($c.Source) -and $_.Source -match '\\.(cmd|bat)$'}|Select-Object -First 1;"
  + "$f=if($a){$a.Source}else{''}}"
  + "elseif($c.CommandType -ne 'Application'){& $c @args;return};"
  + "if($f -match '\\.(cmd|bat)$'){"
  + "$m=[regex]::Match([IO.File]::ReadAllText($f)," + psLiteral(SHIM_INVOCATION.source) + ",'IgnoreCase,Multiline');"
  + "if($m.Success){$t=[IO.Path]::Combine([IO.Path]::GetDirectoryName($f),$m.Groups[1].Value+$m.Groups[2].Value)}};"
  + "if($c.CommandType -eq 'ExternalScript' -and !($t -and [IO.File]::Exists($t))){& $c @args;return};"
  + "if($t){if(![IO.File]::Exists($t)){throw ('npm target not found: '+$t)};"
  + "if($t -match '\\.exe$'){$f=$t}else{$b=[IO.Path]::GetDirectoryName($f);$f=[IO.Path]::Combine($b,'node.exe');"
  + "if(![IO.File]::Exists($f)){$f=(Get-Command node.exe -CommandType Application -ErrorAction Stop|Select-Object -First 1).Source};"
  + "$args=@($t)+$args}};"
  + "$d=if($f -match '\\.(cmd|bat)$'){2}else{0};"
  + "$l=($args|ForEach-Object{$s='\"'+[regex]::Replace([regex]::Replace($_,'(\\\\*)\"','$1$1\\\"'),'(\\\\*)\\z','$1$1')+'\"';"
  + "for($k=0;$k -lt $d;$k++){$s=[regex]::Replace($s,'([()\\]\\[%!^\"`<>&|;, *?])','^$1')};$s}) -join ' ';"
  + "$i=New-Object Diagnostics.ProcessStartInfo $f,$l;$i.UseShellExecute=$false;"
  + "$p=[Diagnostics.Process]::Start($i);$p.WaitForExit();exit $p.ExitCode};";

// Shell-quote one argv token per shell family
function quoteArgForShell(shellPath, value, cmdPasses = 1) {
  const s = value == null ? '' : String(value);
  const base = path.basename(shellPath).toLowerCase();
  const isBashLike = base.includes('bash') || base.includes('zsh') || base === 'sh' || base === 'dash' || base === 'ksh' || base === 'fish' || base === 'nu' || isWslShell(shellPath);
  const isPowerShell = base.includes('powershell') || base.includes('pwsh');

  if (base === 'nu') return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  if (base === 'fish') return "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "'\\''") + "'";
  if (isBashLike) {
    // POSIX: wrap in single quotes, escape embedded single quotes as '\''
    return "'" + s.replace(/'/g, "'\\''") + "'";
  }
  if (isPowerShell) return psLiteral(s);
  return escapeForCmd(s, cmdPasses);
}

function isCmdShell(shellPath) {
  const base = path.basename(shellPath).toLowerCase();
  return base === 'cmd.exe' || base === 'cmd';
}

function isPowerShellShell(shellPath) {
  const base = path.basename(shellPath).toLowerCase();
  return base.includes('powershell') || base.includes('pwsh');
}

function quoteArgvForShell(shellPath, argv, { env, cwd, wrapped } = {}) {
  const passes = env && isCmdShell(shellPath) ? cmdEscapePasses(env, { cwd, wrapped }) : 1;
  return argv.map(a => quoteArgForShell(shellPath, a, passes)).join(' ');
}

function powershellLaunch(argv, prefix, binary = 'claude') {
  const words = prefix.trim().split(/\s+/).filter(Boolean);
  const [target, ...rest] = words.length ? [...words, binary] : [binary];
  return ['__switchboard_launch', target, ...rest, ...argv].map((word, i) => (i ? psLiteral(word) : word)).join(' ');
}

const WINDOWS_COMMAND_LINE_LIMIT = 32767;

function fitsCommandLine(shellPath, command, extraArgs) {
  const { argsToCommandLine } = require('node-pty/lib/windowsPtyAgent');
  const args = shellArgs(shellPath, command, extraArgs, { pty: true, windows: true });
  return argsToCommandLine(shellPath, args).length + 1 <= WINDOWS_COMMAND_LINE_LIMIT;
}

const survivesPowerShellNative = (token, batch) => token !== '' && !/"/.test(token) && !(batch && /[&|<>^%!\r\n]/.test(token)) && !(/\s/.test(token) && token.endsWith('\\'));

function customArgsForLaunch(binary, options, getSetting, cwd) {
  const key = binary === 'codex' ? 'codexCustomArgs' : 'customArgs';
  const project = binary === 'codex' ? {} : getSetting('project:' + cwd) || {};
  const global = getSetting('global') || {};
  const value = options?.[key] !== undefined ? options[key]
    : project[key] !== undefined ? project[key]
      : global[key] !== undefined ? global[key] : SETTING_DEFAULTS[key];
  const check = validateCustomArgs(value);
  if (!check.ok) throw new Error(check.error);
  return value;
}

function codexCommand(shellPath, argv, options = {}) {
  return claudeCommand(shellPath, argv, { ...options, binary: 'codex' });
}

function claudeCommand(shellPath, argv, { env, cwd, prefix = '', windows = isWindows, extraArgs = [], ide = false, binary = 'claude', customArgs = '' } = {}) {
  const check = validateCustomArgs(customArgs);
  if (!check.ok) throw new Error(check.error);
  const suffix = customArgs ? ' ' + customArgs : '';
  const wrapped = !!prefix.trim();
  const quoted = quoteArgvForShell(shellPath, argv, { env, cwd, wrapped });
  const plain = (wrapped ? prefix + ' ' : '') + binary + ' ' + quoted + suffix;
  if (!(windows && isPowerShellShell(shellPath))) return plain;
  const helper = powershellLaunch(argv, prefix, binary) + (customArgs ? ' -- ' + customArgs : '');
  if (fitsCommandLine(shellPath, helper, extraArgs)) return helper;
  const baseline = ide ? (wrapped ? prefix + ' ' : '') + binary + ' ' + quoteArgvForShell(shellPath, argv.slice(0, -1), { env, cwd, wrapped }) + ' --ide' + suffix : plain;
  if (!fitsCommandLine(shellPath, baseline, extraArgs)) return helper;
  const batch = wrapped || powershellReparsesClaude(env || {});
  if (argv.every(token => survivesPowerShellNative(token, batch))) return baseline;
  throw new Error('the launch is too long for PowerShell to pass its arguments exactly: shorten the system prompt or the additional directories, or pick a bash profile');
}

function isUnixLikeShell(shellPath) {
  const base = path.basename(shellPath, path.extname(shellPath)).toLowerCase();
  return isWslShell(shellPath) || /bash|zsh|fish|^sh$|^dash$|^ksh$|^nu$/.test(base);
}

function splitHeadlessCustomArgs(text) {
  const args = [];
  let token = '', quote = '', started = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      if (char === quote) {
        if (text[i + 1] === quote) { token += char; i++; }
        else quote = '';
      } else token += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) { args.push(token); token = ''; started = false; }
    } else {
      token += char;
      started = true;
    }
  }
  if (quote) throw new Error('unclosed custom argument quote');
  if (started) args.push(token);
  return args;
}

// see .ai/contexts/schedule-runner.md ("Windows launches")
function headlessClaudeLaunch(shellPath, argv, { env = {}, profileArgs = [], windows = isWindows, deps, customArgs = '' } = {}) {
  const check = validateCustomArgs(customArgs);
  if (!check.ok) return { error: check.error };
  if (windows && !isUnixLikeShell(shellPath)) {
    let customArgv;
    try { customArgv = splitHeadlessCustomArgs(customArgs); }
    catch (err) { return { error: err.message }; }
    const plan = resolveWindowsClaude([...argv, ...customArgv], env, deps);
    return plan.error ? { error: plan.error } : { program: plan.program, args: plan.args, verbatim: plan.verbatim };
  }
  const command = 'claude ' + quoteArgvForShell(shellPath, argv, { env }) + (customArgs ? ' ' + customArgs : '');
  return { program: shellPath, args: shellArgs(shellPath, command, profileArgs, { windows }), verbatim: false };
}

// Returns spawn args appropriate for the resolved shell
function shellArgs(shellPath, cmd, extraArgs, { pty = false, windows = isWindows } = {}) {
  const base = path.basename(shellPath).toLowerCase();
  const isBashLike = base.includes('bash') || base.includes('zsh') || base === 'sh';
  const isFish = base === 'fish';
  const isNushell = base === 'nu';

  // WSL: pass command via -- to the distribution shell
  // cwd is handled separately via --cd in the spawn call
  if (isWslShell(shellPath)) {
    if (cmd) return [...(extraArgs || []), '--', 'bash', '-l', '-i', '-c', cmd];
    return [...(extraArgs || []), '--', 'bash', '-l', '-i'];
  }

  if (cmd) {
    if (isBashLike) return ['-l', '-i', '-c', cmd];
    if (isFish) return ['-l', '-c', cmd];
    if (isNushell) return ['-l', '-c', cmd];
    if (base.includes('powershell') || base.includes('pwsh')) return ['-NoLogo', '-Command', (windows && cmd.startsWith('__switchboard_launch ') ? PS_PREAMBLE : '') + cmd];
    return pty && isCmdShell(shellPath) ? `/s /c "${cmd}"` : ['/C', cmd];
  }
  if (isBashLike) return ['-l', '-i'];
  if (isFish) return ['-l', '-i'];
  if (isNushell) return ['-l', '-i'];
  if (base.includes('powershell') || base.includes('pwsh')) return ['-NoLogo', '-NoExit'];
  return [];
}

module.exports = { discoverShellProfiles, getShellProfiles, resolveShell, isWindows, isWslShell, windowsToWslPath, shellArgs, quoteArgForShell, quoteArgvForShell, claudeCommand, codexCommand, customArgsForLaunch, headlessClaudeLaunch };

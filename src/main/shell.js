'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const INTEGRATION_DIR = path.join(os.tmpdir(), 'ishell-integration');

// PowerShell 集成脚本：在每次渲染提示符前输出 OSC 133 标记，供渲染层切页
const POWERSHELL_SCRIPT = [
  '# iShell shell integration',
  '$global:__ishell_esc = [char]27',
  '$global:__ishell_bel = [char]7',
  '$global:__ishell_original_prompt = $function:prompt',
  'function global:prompt {',
  '    [Console]::Write($__ishell_esc + "]133;D" + $__ishell_bel + $__ishell_esc + "]133;A" + $__ishell_bel)',
  '    return (& $global:__ishell_original_prompt)',
  '}',
  ''
].join('\n');

const BASH_RC = [
  '# iShell shell integration (generated, do not edit)',
  'if [ -f "$HOME/.bashrc" ]; then . "$HOME/.bashrc"; fi',
  '__ishell_precmd() { local __s=$?; printf "\\033]133;D;%s\\007\\033]133;A\\007" "$__s"; }',
  'if [ -n "${PROMPT_COMMAND:-}" ]; then',
  '  PROMPT_COMMAND="__ishell_precmd;$PROMPT_COMMAND"',
  'else',
  '  PROMPT_COMMAND="__ishell_precmd"',
  'fi',
  ''
].join('\n');

const ZSH_RC = [
  '# iShell shell integration (generated, do not edit)',
  '[[ -f "$HOME/.zshrc" ]] && source "$HOME/.zshrc"',
  '__ishell_precmd() { local __s=$?; printf "\\033]133;D;%s\\007\\033]133;A\\007" "$__s"; }',
  'autoload -Uz add-zsh-hook 2>/dev/null',
  'if (( $+functions[add-zsh-hook] )); then',
  '  add-zsh-hook precmd __ishell_precmd',
  'else',
  '  precmd_functions+=(__ishell_precmd)',
  'fi',
  ''
].join('\n');

function writeIntegrationFile(name, content) {
  fs.mkdirSync(INTEGRATION_DIR, { recursive: true });
  const file = path.join(INTEGRATION_DIR, name);
  fs.writeFileSync(file, content, 'utf8');
  return file;
}

function findInPath(names) {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function buildPowerShell(file, name) {
  const script = writeIntegrationFile('ishell.ps1', POWERSHELL_SCRIPT);
  const args = ['-NoLogo', '-NoExit', '-Command', `& '${script.replace(/'/g, "''")}'`];
  return { file, args, name, integration: true, env: {} };
}

function resolveWindows() {
  const pwsh = findInPath(['pwsh.exe']);
  if (pwsh) return buildPowerShell(pwsh, 'pwsh');

  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const windowsPowerShell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  if (fs.existsSync(windowsPowerShell)) return buildPowerShell(windowsPowerShell, 'powershell');

  return {
    file: process.env.COMSPEC || 'cmd.exe',
    args: [],
    name: 'cmd',
    integration: false,
    env: {}
  };
}

function resolvePosix() {
  const fallback = process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash';
  const file = process.env.SHELL || fallback;
  const base = path.basename(file);

  if (base.includes('zsh')) {
    const zdotdir = path.join(INTEGRATION_DIR, 'zsh');
    fs.mkdirSync(zdotdir, { recursive: true });
    fs.writeFileSync(path.join(zdotdir, '.zshrc'), ZSH_RC, 'utf8');
    return {
      file,
      args: [],
      name: 'zsh',
      integration: true,
      env: { ZDOTDIR: zdotdir }
    };
  }

  if (base.includes('bash')) {
    const rcfile = writeIntegrationFile('ishell.bashrc', BASH_RC);
    return {
      file,
      args: ['--rcfile', rcfile, '-i'],
      name: 'bash',
      integration: true,
      env: {}
    };
  }

  return { file, args: [], name: base, integration: false, env: {} };
}

/**
 * 解析当前平台可用的 Shell，并准备集成脚本。
 * @returns {{ file: string, args: string[], name: string, integration: boolean, env: Record<string, string> }}
 */
function resolveShell() {
  return process.platform === 'win32' ? resolveWindows() : resolvePosix();
}

module.exports = { resolveShell };

function quote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function terminalArgs(session) {
  if (!/^[\w-]+$/.test(session.id) || !session.distro || /[\r\n\0]/.test(session.distro)) throw new Error('Invalid WSL session');
  const url = session.serverUrl ? new URL(session.serverUrl) : null;
  if ((!url && session.cliVersion !== 2) || (url && (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password))) {
    throw new Error('Session server must be a WSL loopback HTTP address');
  }
  if (!session.directory?.startsWith('/') || /[\r\n\0]/.test(session.directory)) throw new Error('Invalid session directory');
  // V2 discovers and authenticates to its shared service itself.
  const invocation = session.cliVersion === 2
    ? `opencode --session ${quote(session.id)} ${quote(session.directory)}`
    : `opencode attach ${quote(url.href)} --session ${quote(session.id)} --dir ${quote(session.directory)}`;
  const command = `exec env PATH="$PATH:$HOME/.opencode/bin:$HOME/.local/bin" ${invocation}`;
  const userArgs = session.user ? ['--user', session.user] : [];
  return ['wsl.exe', '--distribution', session.distro, '--cd', session.directory, ...userArgs, '--exec', 'sh', '-lc', command];
}

module.exports = { terminalArgs };

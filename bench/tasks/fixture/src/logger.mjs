function write(level, scope, message, fields = {}) {
  process.stderr.write(`${JSON.stringify({ level, scope, message, ...fields })}\n`);
}

export function logger(scope = 'app') {
  return {
    info: (message, fields) => write('info', scope, message, fields),
    warn: (message, fields) => write('warn', scope, message, fields),
    error: (message, fields) => write('error', scope, message, fields),
    child: (fields) => logger(`${scope}.${fields?.component || 'child'}`),
  };
}

'use strict';

const oauth = (scopes) => [{ type: 'oauth2', scopes }];

const TITLES = {
  whoami: 'Current profile',
  devices_list: 'List devices',
  device_ping: 'Ping device',
  system_info: 'System information',
  list_directory: 'List directory',
  get_file_info: 'File information',
  fs_read: 'Read file',
  search: 'Search files',
  git_status: 'Git status',
  git_diff: 'Git diff',
  process_start: 'Start approved process',
  process_read: 'Read process output',
  file_write: 'Write file',
  file_edit: 'Edit file',
  file_remove: 'Remove file',
  read_file: 'Read file lines',
  read_multiple_files: 'Read multiple files',
  write_file: 'Write or append file',
  create_directory: 'Create directory',
  move_file: 'Move or rename',
  edit_block: 'Edit block',
  get_device_policy: 'Device policy',
  start_process: 'Start process session',
  read_process_output: 'Read process session output',
  interact_with_process: 'Send input to process',
  force_terminate: 'Terminate process session',
  list_sessions: 'List process sessions',
  list_processes: 'List device processes',
  kill_process: 'Kill process',
  shell_execute: 'Run shell command',
};

function tool(name, description, scope, inputSchema, annotations, extra = {}) {
  const securitySchemes = oauth([scope]);
  return {
    name,
    title: TITLES[name] || name,
    description,
    inputSchema,
    outputSchema: { type: 'object', additionalProperties: true },
    securitySchemes,
    annotations,
    _meta: { securitySchemes },
    ...extra,
  };
}

const RO = { readOnlyHint: true, openWorldHint: false, destructiveHint: false, idempotentHint: true };
const WRITE = { readOnlyHint: false, openWorldHint: false, destructiveHint: false };
const DESTRUCTIVE = { readOnlyHint: false, openWorldHint: false, destructiveHint: true };
const IDEMPOTENT_DESTRUCTIVE = { readOnlyHint: false, openWorldHint: false, destructiveHint: true, idempotentHint: true };
const EXECUTE = { readOnlyHint: false, openWorldHint: true, destructiveHint: true, idempotentHint: false };

const deviceProp = {
  deviceId: { type: 'string', minLength: 1, maxLength: 128, description: 'Target enrolled device ID.' },
};

const TOOLS = [
  tool('whoami', 'Return the profile represented by the current authenticated GodControl connection.', 'profile:read',
    { type: 'object', properties: {}, additionalProperties: false }, RO, {
      outputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1, pattern: '\\S', description: 'Stable opaque profile identifier.' },
          name: { type: 'string', description: 'Display name for the authenticated profile.' },
          email: { type: 'string', description: 'Email address for display only.' },
          nickname: { type: 'string', description: 'Optional account label.' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      _meta: { securitySchemes: oauth(['profile:read']), 'openai/profile': true },
    }),
  tool('devices_list', 'List devices enrolled to the authenticated GodControl account.', 'devices:read',
    { type: 'object', properties: {}, additionalProperties: false }, RO),
  tool('device_ping', 'Check whether one enrolled device is reachable.', 'devices:read',
    { type: 'object', properties: deviceProp, required: ['deviceId'], additionalProperties: false }, RO),
  tool('system_info', 'Read operating-system and runtime information from one enrolled device.', 'system:read',
    { type: 'object', properties: deviceProp, required: ['deviceId'], additionalProperties: false }, RO),
  tool('list_directory', 'List files and directories inside an agent-approved root.', 'files:read',
    { type: 'object', properties: { ...deviceProp, path: { type: 'string' }, depth: { type: 'integer', minimum: 1, maximum: 4, default: 1 } }, required: ['deviceId', 'path'], additionalProperties: false }, RO),
  tool('get_file_info', 'Read metadata for a file or directory inside an agent-approved root.', 'files:read',
    { type: 'object', properties: { ...deviceProp, path: { type: 'string' } }, required: ['deviceId', 'path'], additionalProperties: false }, RO),
  tool('fs_read', 'Read a bounded amount of a file inside an agent-approved root.', 'files:read',
    { type: 'object', properties: { ...deviceProp, path: { type: 'string' }, maxBytes: { type: 'integer', minimum: 1, maximum: 2000000, default: 200000 } }, required: ['deviceId', 'path'], additionalProperties: false }, RO),
  tool('search', 'Search filenames or file content inside an agent-approved root.', 'files:read',
    { type: 'object', properties: { ...deviceProp, root: { type: 'string' }, pattern: { type: 'string', minLength: 1, maxLength: 1000 }, mode: { type: 'string', enum: ['files', 'content'], default: 'content' }, fileGlob: { type: 'string', maxLength: 300 }, maxResults: { type: 'integer', minimum: 1, maximum: 1000, default: 100 } }, required: ['deviceId', 'root', 'pattern'], additionalProperties: false }, RO),
  tool('git_status', 'Read git working-tree status for a repository inside an agent-approved root.', 'git:read',
    { type: 'object', properties: { ...deviceProp, repoPath: { type: 'string' } }, required: ['deviceId', 'repoPath'], additionalProperties: false }, RO),
  tool('git_diff', 'Read the git diff for a repository inside an agent-approved root.', 'git:read',
    { type: 'object', properties: { ...deviceProp, repoPath: { type: 'string' }, staged: { type: 'boolean', default: false } }, required: ['deviceId', 'repoPath'], additionalProperties: false }, RO),
  tool('process_start', 'Start a process only when its executable and cwd are allowed by the device policy.', 'process:run',
    { type: 'object', properties: { ...deviceProp, program: { type: 'string', minLength: 1, maxLength: 128, description: 'Executable name explicitly allowed by the device policy.' }, args: { type: 'array', items: { type: 'string', maxLength: 1000 }, maxItems: 100, default: [] }, cwd: { type: 'string' } }, required: ['deviceId', 'program'], additionalProperties: false }, EXECUTE),
  tool('process_read', 'Read bounded output from a previously started process session.', 'process:run',
    { type: 'object', properties: { ...deviceProp, session_id: { type: 'string' }, wait_ms: { type: 'integer', minimum: 0, maximum: 5000, default: 0 }, offset: { type: 'integer', minimum: 0 }, length: { type: 'integer', minimum: 1, maximum: 1000000, default: 100000 }, tail: { type: 'boolean', default: true } }, required: ['deviceId', 'session_id'], additionalProperties: false }, RO),
  tool('file_write', 'Create or fully replace a text file inside an agent-approved writable root.', 'files:write',
    { type: 'object', properties: { ...deviceProp, path: { type: 'string' }, content: { type: 'string', maxLength: 1000000 } }, required: ['deviceId', 'path', 'content'], additionalProperties: false }, IDEMPOTENT_DESTRUCTIVE),
  tool('file_edit', 'Replace one exact text block in a file inside an agent-approved writable root.', 'files:write',
    { type: 'object', properties: { ...deviceProp, path: { type: 'string' }, old_text: { type: 'string', minLength: 1 }, new_text: { type: 'string' } }, required: ['deviceId', 'path', 'old_text', 'new_text'], additionalProperties: false }, WRITE),
  tool('file_remove', 'Remove one path inside an agent-approved writable root.', 'files:write',
    { type: 'object', properties: { ...deviceProp, path: { type: 'string' } }, required: ['deviceId', 'path'], additionalProperties: false }, DESTRUCTIVE),
];

const pathProp = { type: 'string', minLength: 1, maxLength: 4096, description: 'Absolute path inside an agent-approved root.' };
const sessionProp = { session_id: { type: 'string', minLength: 1, maxLength: 64, description: 'Session ID returned by start_process or shell_execute.' } };
const waitProp = { wait_ms: { type: 'integer', minimum: 0, maximum: 20000, description: 'How long to wait for output before returning (max 20000).' } };
const obj = (properties, required) => ({ type: 'object', properties: { ...deviceProp, ...properties }, required: ['deviceId', ...required], additionalProperties: false });

// Desktop-Commander-parity tools (v0.4). Older agents answer these with
// "Tool is not available on this agent", which the hub reports as an
// actionable "update the agent" error, so existing enrollments keep working.
TOOLS.push(
  tool('read_file', 'Read a text file by lines inside an agent-approved root. offset is the 0-based start line (negative = last N lines); length is the number of lines (default 1000).', 'files:read',
    obj({ path: pathProp, offset: { type: 'integer', minimum: -20000, default: 0 }, length: { type: 'integer', minimum: 1, maximum: 20000, default: 1000 } }, ['path']), RO),
  tool('read_multiple_files', 'Read up to 50 text files at once inside agent-approved roots. Per-file errors are returned inline.', 'files:read',
    obj({ paths: { type: 'array', items: pathProp, minItems: 1, maxItems: 50 }, length: { type: 'integer', minimum: 1, maximum: 20000, default: 1000, description: 'Max lines per file.' } }, ['paths']), RO),
  tool('write_file', 'Write a text file inside an agent-approved writable root. mode "rewrite" replaces the file, "append" adds to the end. Parent directories are created. Write large files in chunks with append.', 'files:write',
    obj({ path: pathProp, content: { type: 'string', maxLength: 1000000 }, mode: { type: 'string', enum: ['rewrite', 'append'], default: 'rewrite' } }, ['path', 'content']), IDEMPOTENT_DESTRUCTIVE),
  tool('create_directory', 'Create a directory (and missing parents) inside an agent-approved writable root.', 'files:write',
    obj({ path: pathProp }, ['path']), { ...WRITE, idempotentHint: true }),
  tool('move_file', 'Move or rename a file or directory. Source and destination must both be inside agent-approved writable roots.', 'files:write',
    obj({ source: pathProp, destination: pathProp, overwrite: { type: 'boolean', default: false } }, ['source', 'destination']), DESTRUCTIVE),
  tool('edit_block', 'Replace exact text in a file inside an agent-approved writable root. old_string must occur exactly expected_replacements times (default 1).', 'files:write',
    obj({ path: pathProp, old_string: { type: 'string', minLength: 1, maxLength: 1000000 }, new_string: { type: 'string', maxLength: 1000000 }, expected_replacements: { type: 'integer', minimum: 1, maximum: 10000, default: 1 } }, ['path', 'old_string', 'new_string']), WRITE),
  tool('get_device_policy', 'Show the device policy: approved read/write roots, allowed programs, whether shell execution is enabled, and limits.', 'system:read',
    obj({}, []), RO),
  tool('start_process', 'Start a long-running or interactive process session (dev server, REPL, build). Give either program+args (must be on the device allowlist) or command (+shell) when shell execution is enabled. Returns session_id and initial output.', 'process:run',
    obj({
      program: { type: 'string', minLength: 1, maxLength: 260, description: 'Allowlisted executable name or exact allowlisted absolute path (e.g. C:\\xampp\\php\\php.exe).' },
      args: { type: 'array', items: { type: 'string', maxLength: 4000 }, maxItems: 200, default: [] },
      command: { type: 'string', minLength: 1, maxLength: 32000, description: 'Shell command line (requires shell execution enabled in device policy).' },
      shell: { type: 'string', enum: ['powershell', 'pwsh', 'cmd', 'bash', 'sh'], description: 'Shell for command. Default powershell on Windows, bash on Linux.' },
      cwd: pathProp,
      timeout_ms: { type: 'integer', minimum: 1000, maximum: 3600000, description: 'Kill the process after this long (default from device policy).' },
      interactive: { type: 'boolean', default: true, description: 'Keep stdin open for interact_with_process.' },
      ...waitProp,
    }, []), EXECUTE),
  tool('read_process_output', 'Read new output from a process session since the last read (or from offset). Waits up to wait_ms for new output.', 'process:run',
    obj({ ...sessionProp, ...waitProp, offset: { type: 'integer', minimum: 0 }, length: { type: 'integer', minimum: 1, maximum: 1000000, default: 100000 } }, ['session_id']), RO),
  tool('interact_with_process', 'Send a line of input to a running interactive process session (REPL, prompt) and return the new output.', 'process:run',
    obj({ ...sessionProp, input: { type: 'string', maxLength: 100000 }, newline: { type: 'boolean', default: true }, ...waitProp }, ['session_id', 'input']), EXECUTE),
  tool('force_terminate', 'Terminate a process session started by GodControl (including its child processes).', 'process:run',
    obj({ ...sessionProp }, ['session_id']), DESTRUCTIVE),
  tool('list_sessions', 'List process sessions started by GodControl on the device, with status and runtime.', 'process:run',
    obj({}, []), RO),
  tool('list_processes', 'List running operating-system processes on the device (pid, name, usage).', 'system:read',
    obj({ filter: { type: 'string', maxLength: 200, description: 'Case-insensitive substring of the process name.' }, limit: { type: 'integer', minimum: 1, maximum: 2000, default: 200 } }, []), RO),
  tool('kill_process', 'Kill a process by pid. Only processes started by GodControl unless the device policy allows killing any process.', 'process:run',
    obj({ pid: { type: 'integer', minimum: 1 }, force: { type: 'boolean', default: false } }, ['pid']), DESTRUCTIVE),
  tool('shell_execute', 'Run one shell command (PowerShell or cmd on Windows, bash on Linux) in an approved cwd and return its output. Only available when the device policy enables shell execution. If it is still running after wait_ms, use read_process_output with the returned session_id.', 'process:run',
    obj({
      command: { type: 'string', minLength: 1, maxLength: 32000 },
      shell: { type: 'string', enum: ['powershell', 'pwsh', 'cmd', 'bash', 'sh'] },
      cwd: pathProp,
      timeout_ms: { type: 'integer', minimum: 1000, maximum: 3600000, default: 60000 },
      wait_ms: { type: 'integer', minimum: 0, maximum: 20000, default: 15000 },
    }, ['command']), EXECUTE),
);

const searchTool = TOOLS.find((t) => t.name === 'search');
Object.assign(searchTool.inputSchema.properties, {
  regex: { type: 'boolean', default: false, description: 'Treat pattern as a JavaScript regular expression.' },
  caseSensitive: { type: 'boolean', default: false },
  contextLines: { type: 'integer', minimum: 0, maximum: 10, default: 0 },
  maxDepth: { type: 'integer', minimum: 0, maximum: 32, default: 8 },
  maxFiles: { type: 'integer', minimum: 1, maximum: 50000, default: 5000, description: 'Max directory entries to visit.' },
  includeHidden: { type: 'boolean', default: false },
  includeIgnored: { type: 'boolean', default: false, description: 'Also search node_modules, vendor, .git.' },
  timeoutMs: { type: 'integer', minimum: 500, maximum: 25000, default: 15000 },
});
searchTool.description = 'Search file names (mode=files) or file content (mode=content, returns line numbers) inside an agent-approved root. Supports regex, case sensitivity, context lines and configurable limits.';

const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

const LOCAL_MAPPING = {
  device_ping: { localTool: 'ping', stripDevice: true },
  system_info: { localTool: 'system_info', stripDevice: true },
  list_directory: { localTool: 'fs_list', stripDevice: true },
  get_file_info: { localTool: 'fs_info', stripDevice: true },
  fs_read: { localTool: 'fs_read', stripDevice: true },
  git_status: { localTool: 'git_status', stripDevice: true },
  git_diff: { localTool: 'git_diff', stripDevice: true },
  file_write: { localTool: 'fs_write', stripDevice: true },
  file_edit: { localTool: 'edit_block', stripDevice: true },
  file_remove: { localTool: 'remove_path', stripDevice: true },
  read_file: { localTool: 'read_file', stripDevice: true, fallback: true },
  read_multiple_files: { localTool: 'read_multiple_files', stripDevice: true, fallback: true },
  write_file: { localTool: 'write_file', stripDevice: true, fallback: true },
  create_directory: { localTool: 'create_directory', stripDevice: true, fallback: true },
  move_file: { localTool: 'move_file', stripDevice: true, fallback: true },
  edit_block: { localTool: 'edit_block', stripDevice: true, fallback: true },
};

// Tools the agent executes itself (process sessions live in the agent so they
// work identically on Windows and Linux).
const AGENT_TOOLS = new Set([
  'process_start', 'process_read', 'get_device_policy', 'start_process', 'read_process_output',
  'interact_with_process', 'force_terminate', 'list_sessions', 'list_processes', 'kill_process', 'shell_execute',
]);

module.exports = { TOOLS, BY_NAME, LOCAL_MAPPING, AGENT_TOOLS };

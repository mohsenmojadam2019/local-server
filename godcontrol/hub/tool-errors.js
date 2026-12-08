'use strict';

/**
 * Translate only known, routine device policy failures to actionable MCP errors.
 * All text coming back from a remote agent is untrusted: never mirror it.
 * Unexpected failures still return the hub's generic Internal error.
 */
function classifyDeviceToolError(error) {
  const message = String(error?.message || '');
  const exact = new Map([
    ['Path is outside the configured policy roots', {
      code: -32012, message: 'Path denied by device policy. Use an approved project root.',
    }],
    ['Program is not allowed by device policy', {
      code: -32013, message: 'Program denied by device allowlist. Use an approved executable.',
    }],
    ['Program must be a bare executable name', {
      code: -32013, message: 'Executable must be an approved bare name or an exact allowlisted absolute path, not a shell expression.',
    }],
    ['No allowed roots configured', {
      code: -32012, message: 'No approved device paths are configured. Review local agent policy.',
    }],
    ['maxBytes exceeds device policy', {
      code: -32014, message: 'maxBytes is above the device read limit. Request fewer bytes.',
    }],
    ['length exceeds device policy', {
      code: -32014, message: 'Requested output length is above the device limit.',
    }],
    ['Path is required', {
      code: -32602, message: 'A file path is required for this operation.',
    }],
    ['Device call timed out', {
      code: -32015, message: 'Device did not respond before the call timeout. Check connection and load.',
    }],
    ['Tool is not available on this agent', {
      code: -32016, message: 'This device runs an older GodControl agent without this tool. Update GodControl on the device (git pull, then re-run the installer).',
    }],
    ['Shell execution is disabled by device policy', {
      code: -32013, message: 'Shell execution is disabled on this device. Use an allowlisted program, or enable shell execution in the device installer (-AllowShell).',
    }],
    ['Process was not started by GodControl and device policy forbids killing it', {
      code: -32013, message: 'Only processes started by GodControl can be killed on this device.',
    }],
    ['Refusing to kill the GodControl agent', { code: -32013, message: 'Refusing to kill the GodControl agent itself.' }],
    ['Unknown process session', { code: -32602, message: 'Unknown process session. Call list_sessions for active session IDs.' }],
    ['Process session is not running', { code: -32602, message: 'The process session has already exited.' }],
    ['Process session was started without interactive stdin', { code: -32602, message: 'This session has no interactive stdin. Start it with start_process interactive=true.' }],
    ['Too many running process sessions', { code: -32014, message: 'Too many running process sessions. Terminate some with force_terminate.' }],
    ['Arguments contain characters that are unsafe for a .cmd/.bat program', { code: -32013, message: 'Arguments contain cmd metacharacters, which are refused for .cmd/.bat programs. Use shell_execute when shell execution is enabled.' }],
    ['PowerShell scripts require shell execution', { code: -32013, message: 'PowerShell scripts must be run through shell_execute.' }],
    ['Invalid shell command', { code: -32602, message: 'Shell command must be a non-empty string up to 32000 characters.' }],
    ['Unsupported shell for this device', { code: -32602, message: 'That shell is not supported on this device (Windows: powershell, pwsh, cmd; Linux: bash, sh).' }],
    ['old_text not found', { code: -32602, message: 'The text to replace was not found in the file. Read the file and copy the exact text.' }],
    ['old_text must be unique', { code: -32602, message: 'The text to replace occurs more than once. Add surrounding context or set expected_replacements.' }],
    ['old_text occurrence count does not match expected_replacements', { code: -32602, message: 'The number of occurrences differs from expected_replacements.' }],
    ['Destination already exists', { code: -32602, message: 'Destination already exists. Pass overwrite=true to replace it.' }],
    ['Path is not a regular file', { code: -32602, message: 'The path is not a regular file.' }],
    ['Removal is restricted to regular files', { code: -32602, message: 'Only regular files can be removed.' }],
    ['Invalid regular expression', { code: -32602, message: 'The search pattern is not a valid regular expression.' }],
    ['paths must be a non-empty array', { code: -32602, message: 'paths must be a non-empty array.' }],
    ['Invalid pid', { code: -32602, message: 'pid must be a positive integer.' }],
  ]);
  if (exact.has(message)) return { status: 400, ...exact.get(message) };
  if (/\bmaxBytes\b/i.test(message) && /\b(exceed|size|large|limit|greater)\w*\b/i.test(message)) {
    return { status: 400, code: -32014, message: 'File exceeds requested maxBytes. Check get_file_info and retry with an adequate byte limit within device policy.' };
  }
  // Node filesystem errors embed absolute paths: report only the code.
  const fsCode = /^(ENOENT|EACCES|EPERM|EISDIR|ENOTDIR|ENOTEMPTY|EBUSY|EEXIST)\b/.exec(message);
  if (fsCode) {
    const text = {
      ENOENT: 'File or directory not found.', EACCES: 'Permission denied by the operating system.', EPERM: 'Operation not permitted by the operating system.',
      EISDIR: 'Path is a directory.', ENOTDIR: 'A path component is not a directory.', ENOTEMPTY: 'Directory is not empty.', EBUSY: 'File is busy or locked.', EEXIST: 'Path already exists.',
    }[fsCode[1]];
    return { status: 400, code: -32017, message: text };
  }
  if (/^File exceeds device read limit/.test(message)) {
    return { status: 400, code: -32014, message: 'File is too large to read whole. Use read_file with offset/length or fs_read with maxBytes.' };
  }
  return null;
}

module.exports = { classifyDeviceToolError };

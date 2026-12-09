'use strict';

/**
 * Desktop-Commander-parity operations shared by the agent and the Windows
 * loopback MCP. Names here are LOCAL operation names (what the agent sends to
 * the local MCP, or runs in-process).
 */
const fsOps = require('./fs-ops');
const { MAX_WAIT_MS } = require('./process-manager');

function clampInt(value, def, min, max) {
  const n = Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : def;
  return Math.min(Math.max(n, min), max);
}

async function defaultCwd(policy, cwd) {
  if (cwd) return policy.assertPath(cwd, false);
  const first = policy.writeRoots[0] || policy.readRoots[0];
  if (!first) throw new Error('No allowed roots configured');
  return policy.assertPath(first, false);
}

function createOperations({ policy, processes }) {
  const fsHandlers = {
    read_file: (a) => fsOps.readFile(policy, a),
    read_multiple_files: (a) => fsOps.readMultipleFiles(policy, a),
    write_file: (a) => fsOps.writeFile(policy, a),
    create_directory: (a) => fsOps.createDirectory(policy, a),
    move_file: (a) => fsOps.moveFile(policy, a),
    edit_block: (a) => fsOps.editBlock(policy, a),
    search_files: (a) => fsOps.search(policy, { ...a, mode: 'files' }),
    search_content: (a) => fsOps.search(policy, { ...a, mode: 'content' }),
  };

  const processHandlers = {
    get_device_policy: async () => ({ platform: process.platform, ...policy.describe() }),
    start_process: async (a) => {
      const cwd = await defaultCwd(policy, a.cwd);
      const started = a.command
        ? processes.startShell({ command: a.command, shell: a.shell, cwd, policy, timeout_ms: a.timeout_ms, interactive: a.interactive !== false })
        : processes.start({ program: a.program, args: a.args || [], cwd, policy, timeout_ms: a.timeout_ms, interactive: a.interactive !== false });
      const initial = await processes.readWait({ session_id: started.session_id, wait_ms: clampInt(a.wait_ms, 2000, 0, MAX_WAIT_MS), new_only: true, length: policy.maxOutputBytes });
      return { ...started, status: initial.status, exit_code: initial.exit_code, output: initial.output, next_offset: initial.next_offset };
    },
    shell_execute: async (a) => {
      const cwd = await defaultCwd(policy, a.cwd);
      const started = processes.startShell({ command: a.command, shell: a.shell, cwd, policy, timeout_ms: a.timeout_ms || 60000, interactive: false });
      const waitMs = clampInt(a.wait_ms, 15000, 0, MAX_WAIT_MS);
      const deadline = Date.now() + waitMs;
      let out = processes.read({ session_id: started.session_id, new_only: true, length: policy.maxOutputBytes });
      let output = out.output;
      while (out.status === 'running' && Date.now() < deadline) {
        out = await processes.readWait({ session_id: started.session_id, wait_ms: Math.max(1, deadline - Date.now()), new_only: true, length: policy.maxOutputBytes });
        output += out.output;
      }
      // Drain anything emitted between the exit event and the last read.
      if (out.status !== 'running') {
        await new Promise((r) => setTimeout(r, 50));
        output += processes.read({ session_id: started.session_id, new_only: true, length: policy.maxOutputBytes }).output;
      }
      if (output.length > policy.maxOutputBytes) output = output.slice(output.length - policy.maxOutputBytes);
      return {
        session_id: started.session_id,
        pid: started.pid,
        shell: started.program,
        status: out.status,
        exit_code: out.exit_code,
        completed: out.status !== 'running',
        output,
        hint: out.status === 'running' ? 'Still running; call read_process_output with this session_id.' : undefined,
      };
    },
    read_process_output: (a) => processes.readWait({ session_id: a.session_id, wait_ms: clampInt(a.wait_ms, 1000, 0, MAX_WAIT_MS), new_only: a.offset === undefined, offset: a.offset, tail: false, length: clampInt(a.length, 100000, 1, policy.maxOutputBytes) }),
    interact_with_process: (a) => processes.write({ session_id: a.session_id, input: a.input, newline: a.newline !== false, wait_ms: clampInt(a.wait_ms, 1500, 0, MAX_WAIT_MS) }),
    close_process_stdin: async (a) => processes.closeStdin({ session_id: a.session_id }),
    force_terminate: (a) => processes.terminate({ session_id: a.session_id }),
    list_sessions: async () => processes.list(),
    list_processes: (a) => processes.listProcesses({ filter: a.filter, limit: a.limit }),
    kill_process: (a) => processes.killProcess({ pid: a.pid, force: a.force, policy }),
  };

  return { fsHandlers, processHandlers };
}

module.exports = { createOperations, defaultCwd };

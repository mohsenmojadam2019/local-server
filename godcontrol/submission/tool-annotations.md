# Tool annotation justifications

| Tool | readOnly | openWorld | destructive | Scope | Justification |
|---|---:|---:|---:|---|---|
| whoami | true | false | false | profile:read | Reads only the linked GodControl account profile. |
| devices_list | true | false | false | devices:read | Lists only devices in the authenticated account. |
| device_ping | true | false | false | devices:read | Reads connectivity for one private device. |
| system_info | true | false | false | system:read | Reads bounded system information. |
| list_directory | true | false | false | files:read | Lists a policy-bounded private filesystem path. |
| get_file_info | true | false | false | files:read | Reads metadata only. |
| fs_read | true | false | false | files:read | Reads bounded file content only. |
| search | true | false | false | files:read | Searches only configured private roots. |
| git_status | true | false | false | git:read | Reads repository status. |
| git_diff | true | false | false | git:read | Reads repository changes. |
| process_start | false | true | true | process:run | Starts an allowlisted local process. Allowed programs can still access public networks or perform difficult-to-reverse actions depending on arguments, so ChatGPT must treat it as open-world and destructive. The device agent enforces an executable allowlist and approved cwd before execution. |
| process_read | true | false | false | process:run | Reads output from an existing process session. |
| file_write | false | false | true | files:write | Can create, append to, or overwrite a file inside an explicitly writable root; overwrite can destroy prior user data, so it is marked destructive. |
| file_edit | false | false | false | files:write | Applies an exact-text edit only inside an explicitly writable root. |
| file_remove | false | false | true | files:write | Deletes a path and can be irreversible. |
| read_file | true | false | false | files:read | Reads a line range of a file inside approved roots. |
| read_multiple_files | true | false | false | files:read | Reads up to 50 files inside approved roots. |
| write_file | false | false | true | files:write | Rewrites or appends to a file in a writable root; rewrite can destroy prior content. |
| create_directory | false | false | false | files:write | Creates directories in a writable root (idempotent). |
| move_file | false | false | true | files:write | Moves/renames within writable roots; overwrite=true can replace a destination. |
| edit_block | false | false | false | files:write | Exact-text replacement with an expected occurrence count. |
| get_device_policy | true | false | false | system:read | Reads the device's own policy (roots, programs, switches). |
| start_process | false | true | true | process:run | Starts an allowlisted program, or a shell command only when the device enables shell execution. |
| read_process_output | true | false | false | process:run | Reads output of a GodControl process session. |
| interact_with_process | false | true | true | process:run | Writes stdin to a running session; effect depends on the program. |
| force_terminate | false | false | true | process:run | Stops a GodControl session and its children. |
| list_sessions | true | false | false | process:run | Lists GodControl process sessions. |
| list_processes | true | false | false | system:read | Lists OS processes (pid, name, usage). |
| kill_process | false | false | true | process:run | Kills a GodControl-started process; others only when the device allows it. |
| shell_execute | false | true | true | process:run | Runs a PowerShell/cmd/bash command. Disabled unless the device owner installs with -AllowShell / GODCONTROL_ALLOW_SHELL=true; cwd must be in an approved root. |

All tools are `openWorldHint=false` because they act on bounded authenticated private devices rather than arbitrary public internet entities.

import type { PermissionDecision, PolicyEngine } from '../domain/interfaces.js';
import type { ToolCall } from '../domain/protocol.js';

export interface DefaultPolicyOptions {
  allowShell?: boolean;
  autoApproveWrites?: boolean;
  trustedWorkspace?: boolean;
  allowDeviceActions?: boolean;
  readOnly?: boolean;
}

export class DefaultPolicyEngine implements PolicyEngine {
  private readonly hardDeniedCommandPatterns = [
    /\brm\s+-rf\b/i,
    /\bdel\s+\/s\b/i,
    /\brmdir\s+\/s\b/i,
    /\bformat\b/i,
    /\bdiskpart\b/i,
    /\bshutdown\b/i,
    /\breboot\b/i,
    /git\s+push/i,
    /git\s+reset\s+--hard/i,
    /git\s+clean\s+-[a-z]*f/i,
    /\breg\s+delete\b/i,
    /\bpowershell(?:\.exe)?\b.*-enc(?:odedcommand)?\b/i,
    /(^|[\s\\/])\.env(?:\.|$|[\s])/i,
    /(^|[\s\\/])local\.properties(?:$|[\s])/i,
    /\b(?:id_rsa|id_ed25519|credentials\.json|service-account\.json)\b/i,
    /\.(?:pem|p12|pfx|jks|keystore)(?:\s|$)/i,
    /(?:curl|wget|Invoke-WebRequest|iwr)\b[^\n]*(?:\|\s*(?:sh|bash|zsh|powershell)|-OutFile)/i
  ];

  constructor(private readonly options: DefaultPolicyOptions = {}) {}

  async evaluate(call: ToolCall): Promise<PermissionDecision> {
    if (this.options.readOnly && [
      'apply_patch', 'write_file', 'move_path', 'delete_path', 'git_checkpoint', 'git_restore_checkpoint',
      'build_project', 'test_project', 'lint_project', 'verify_project', 'run_command',
      'adb_install', 'adb_launch', 'adb_clear_logcat', 'adb_screenshot', 'android_device_check'
    ].includes(call.tool)) return 'deny';

    if (['list_files', 'read_file', 'search_code', 'git_status', 'git_diff', 'project_info', 'repo_map', 'classify_error', 'adb_devices', 'adb_logcat'].includes(call.tool)) {
      return 'allow';
    }

    if (['apply_patch', 'write_file'].includes(call.tool)) {
      return this.options.autoApproveWrites === false ? 'ask' : 'allow';
    }

    if (['move_path', 'delete_path', 'git_restore_checkpoint'].includes(call.tool)) return 'ask';

    if (call.tool === 'git_checkpoint') return 'allow';

    if (['build_project', 'test_project', 'lint_project', 'verify_project'].includes(call.tool)) {
      return this.options.trustedWorkspace ? 'allow' : 'ask';
    }

    if (['adb_install', 'adb_launch', 'adb_clear_logcat', 'adb_screenshot', 'android_device_check'].includes(call.tool)) {
      return this.options.allowDeviceActions ? 'ask' : 'deny';
    }

    if (call.tool === 'run_command') {
      const command = typeof call.arguments.command === 'string' ? normalizeCommand(call.arguments.command) : '';
      if (this.hardDeniedCommandPatterns.some((pattern) => pattern.test(command))) return 'deny';
      return this.options.allowShell ? 'ask' : 'deny';
    }

    return 'ask';
  }
}

function normalizeCommand(command: string): string {
  return command.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}

import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import type { ApprovalService } from '../../domain/interfaces.js';
import type { ToolCall } from '../../domain/protocol.js';

export class ConsoleApprovalService implements ApprovalService {
  async approve(call: ToolCall): Promise<boolean> {
    if (!input.isTTY) return false;
    const rl = readline.createInterface({ input, output });
    try {
      output.write(`\nApproval required for ${call.tool}:\n${JSON.stringify(call.arguments, null, 2)}\n`);
      const answer = (await rl.question('Approve? [y/N] ')).trim().toLowerCase();
      return answer === 'y' || answer === 'yes';
    } finally {
      rl.close();
    }
  }
}

export class DenyApprovalService implements ApprovalService {
  async approve(): Promise<boolean> { return false; }
}

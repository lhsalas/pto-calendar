import { describe, expect, it } from 'vitest';
import { setupPrompts } from '../../src/lib/setupPrompts';

describe('agent setup prompts', () => {
  it.each(Object.entries(setupPrompts))('%s asks before enabling writes', (_, prompt) => {
    const text = prompt.replace(/\s+/g, ' ');
    expect(text).toMatch(/First ask me .*read-only .*or read\/write .*\?"/);
    expect(text).toContain('Wait for my answer.');
    expect(text).toContain('Keep writes off unless I explicitly choose read/write.');
    expect(text).toContain('Never ask for, read, print or store my token.');
    expect(text).toContain('pto:read');
    expect(text).toContain('get my approval before each write');
  });

  it('uses the CLI switch only for installs that include the CLI', () => {
    for (const prompt of [setupPrompts.CLI, setupPrompts.Both]) {
      expect(prompt).toContain('For read-only, leave PTO_CLI_WRITES unset');
      expect(prompt).toContain('PTO_CLI_WRITES=1 for a single approved');
    }
    expect(setupPrompts.MCP).not.toContain('PTO_CLI_WRITES');
    expect(setupPrompts['Docker MCP']).not.toContain('PTO_CLI_WRITES');
    expect(setupPrompts.CLI).not.toContain('PTO_MCP_WRITES');
  });

  it.each(['MCP', 'Both', 'Docker MCP'] as const)('%s checks the tools for each mode', (client) => {
    const text = setupPrompts[client].replace(/\s+/g, ' ');
    expect(text).toMatch(
      /PTO_MCP_WRITES=0 for read-only or (-e )?PTO_MCP_WRITES=1 for read\/write/,
    );
    expect(text).toContain('tools/list without credentials or tool calls');
    expect(text).toContain('only pto_list and pto_get for read-only');
    expect(text).toContain('For read/write, also expect pto_create, pto_update and pto_delete');
    expect(text).toContain('use preview first and apply only after approval');
  });

  it('keeps the Docker filesystem read-only in either mode', () => {
    const docker = setupPrompts['Docker MCP'];
    expect(docker).toContain('docker run --rm -i --read-only');
    expect(docker).toContain('-e PTO_MCP_WRITES=1');
    expect(docker).toContain('Do not forward credentials during setup.');
  });
});

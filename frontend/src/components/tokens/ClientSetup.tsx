import { useState, type JSX } from 'react';
import {
  dockerGuide,
  imageName,
  nativeGuide,
  releaseUrl,
  setupPrompts,
} from '../../lib/setupPrompts';

type Client = keyof typeof setupPrompts;
const clients: Client[] = ['CLI', 'MCP', 'Both', 'Docker MCP'];

function AgentPrompt({ client }: { client: Client }): JSX.Element {
  const [result, setResult] = useState<'idle' | 'copied' | 'failed'>('idle');
  const prompt = setupPrompts[client];

  async function handleCopy(): Promise<void> {
    setResult('idle');
    try {
      await navigator.clipboard.writeText(prompt);
      setResult('copied');
    } catch {
      setResult('failed');
    }
  }

  return (
    <div className="mt-3">
      <div className="rounded border border-border bg-surface-3 py-3 focus-within:outline-2 focus-within:outline-accent-500 dark:border-border-dark dark:bg-surface-dark-3">
        <textarea
          aria-label="Installation prompt"
          readOnly
          spellCheck={false}
          value={prompt}
          rows={5}
          className="block w-full resize-y bg-transparent px-3 font-mono text-xs leading-5 text-ink outline-none dark:text-ink-dark"
        />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <button
          type="button"
          onClick={() => void handleCopy()}
          onBlur={() => {
            if (result === 'copied') setResult('idle');
          }}
          className="min-h-11 rounded bg-accent-600 px-4 py-2 font-medium text-white hover:bg-accent-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500"
        >
          Copy prompt
        </button>
        <span role="status">{result === 'copied' ? 'Prompt copied.' : ''}</span>
        {result === 'failed' ? (
          <span role="alert">
            Copy failed. Your clipboard may still hold a token. Select and copy the prompt above
            manually.
          </span>
        ) : null}
      </div>
    </div>
  );
}

function EnvironmentLogin(): JSX.Element {
  return (
    <p>
      Use a trusted launcher to set <code>PTO_API_ORIGIN</code> (your HTTPS site) and{' '}
      <code>PTO_API_TOKEN</code> together. Omit <code>--profile</code>. If your MCP host supports
      masked input, enter the token there.
    </p>
  );
}

export function ClientSetup(): JSX.Element {
  const [client, setClient] = useState<Client>('Both');
  const docker = client === 'Docker MCP';

  return (
    <section
      id="cli-setup"
      aria-labelledby="cli-setup-heading"
      className="mb-10 border-t border-border pt-6 text-sm dark:border-border-dark"
    >
      <h2 id="cli-setup-heading" className="font-display text-lg font-semibold tracking-tight">
        CLI and local MCP setup
      </h2>
      <p className="mt-1 text-ink-muted dark:text-ink-muted-dark">
        Your agent will ask whether you want read-only or read/write access. Installation and tool
        discovery need no token. Never paste a token into chat or an agent prompt.
      </p>
      <fieldset className="mt-4">
        <legend className="sr-only">What do you want to install?</legend>
        <div className="grid max-w-lg grid-cols-2 gap-1 rounded-lg bg-surface-2 p-1 sm:grid-cols-4 dark:bg-surface-dark-2">
          {clients.map((option) => (
            <label key={option} className="cursor-pointer">
              <input
                type="radio"
                name="client"
                className="peer sr-only"
                checked={client === option}
                onChange={() => setClient(option)}
                value={option}
              />
              <span className="flex min-h-11 items-center justify-center rounded font-medium hover:underline peer-checked:bg-ink peer-checked:text-surface peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent-500 dark:peer-checked:bg-ink-dark dark:peer-checked:text-ink">
                {option}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="mt-4 grid max-w-5xl gap-5 lg:grid-cols-2 lg:gap-8">
        <div className="min-w-0">
          <h3 className="font-semibold">1. Give this prompt to your agent</h3>
          <p className="mt-1 text-ink-muted dark:text-ink-muted-dark">
            {docker ? (
              <>
                Run MCP locally with Docker, without installing the CLI. Use the digest for{' '}
                <code className="wrap-anywhere">{imageName}</code> from{' '}
                <a href={releaseUrl} className="underline underline-offset-2">
                  GitHub Releases
                </a>
                .
              </>
            ) : (
              <>
                One download from{' '}
                <a href={releaseUrl} className="underline underline-offset-2">
                  GitHub Releases
                </a>{' '}
                includes both tools for Windows, macOS and Linux.{' '}
                {client !== 'MCP' && 'You can add the global CLI skill. '}
                {client !== 'CLI' && 'Register MCP in your user settings.'}
              </>
            )}
          </p>
          <AgentPrompt key={client} client={client} />
        </div>
        <div className="min-w-0 space-y-2 wrap-anywhere text-ink-muted dark:text-ink-muted-dark">
          <h3 className="font-semibold text-ink dark:text-ink-dark">2. Connect privately</h3>
          {docker ? (
            <>
              <EnvironmentLogin />
              <p>
                <strong>Docker inspection can reveal environment values</strong> even with masked
                input. To keep the token out of the environment, mount a read-only file at{' '}
                <code>/etc/pto/api-token</code>. Keep <code>PTO_API_ORIGIN</code> and replace{' '}
                <code>PTO_API_TOKEN</code> with <code>PTO_API_TOKEN_FILE=/etc/pto/api-token</code>.
              </p>
            </>
          ) : (
            <>
              <p>
                Run{' '}
                <code className="font-semibold text-ink dark:text-ink-dark">pto auth login</code>{' '}
                once in a private terminal. Confirm your site and enter the token at the hidden
                prompt. Both clients share your operating system’s credential store.
              </p>
              <details key={client}>
                <summary className="cursor-pointer font-medium text-ink dark:text-ink-dark">
                  Use environment variables instead
                </summary>
                <EnvironmentLogin />
              </details>
            </>
          )}
          <a
            className="inline-block underline underline-offset-2"
            href={docker ? dockerGuide : nativeGuide}
          >
            {docker ? 'Docker MCP guide' : 'Native setup guide'}
          </a>
        </div>
      </div>
      <p className="mt-5 max-w-3xl text-ink-muted dark:text-ink-muted-dark">
        <span className="font-medium text-ink dark:text-ink-dark">About AI providers.</span> Your AI
        provider can see calendar data sent to your assistant, including private notes if you grant
        access. Writes require you to opt in and approve each change.
      </p>
    </section>
  );
}

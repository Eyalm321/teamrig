import type { ReliedVariables } from '../core/secret-env.ts';
import { terminalInsideVariables } from '../open/open-tab.ts';
import { reliedVariablesOf } from './host.ts';
import type { CliRuntime } from './runtime.ts';

/** The variables no terminal host may have left out, as the adapters declare them: the AI CLI hosts' and the terminals'. */
export async function neededVariablesOf(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform'>): Promise<ReliedVariables> {
  return { names: reliedVariablesOf(runtime), terminals: await terminalInsideVariables() };
}

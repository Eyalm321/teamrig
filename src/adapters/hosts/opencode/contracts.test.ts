import {
  bind,
  LAUNCHER_CONTRACT,
  MODELS_CONTRACT,
  PERMISSION_MODE_CONTRACT,
  PERMISSIONS_CONTRACT,
  SANDBOX_WRITER_CONTRACT,
  STEPS_CONTRACT,
  type LauncherWorld,
  type ModelsWorld,
  type PermissionModeWorld,
  type SandboxWriterWorld,
  type StepsWorld,
} from '../../../conformance/index.ts';
import { describeContracts } from '../../../testing/contracts.ts';
import { declaration } from './declaration.ts';
import { hookBridge } from './hook-bridge.ts';
import { hostModels } from './models.ts';
import { hostPaths } from './paths.ts';
import { opencodePermissions } from './permissions.ts';
import { opencodePermissionsWorld } from '../../../testing/opencode-permissions-world.ts';
import { sessionLauncher } from './session-launcher.ts';
import { hostSteps } from './steps.ts';
import { toolCallShape } from './tool-call.ts';

/**
 * The sandbox writer needs a rewritten tool input, which OpenCode's bridge does not claim until slice 3 proves it. Every
 * case is left out with that reason, as `hooks.sandbox-writer` stays partial.
 */
const world: SandboxWriterWorld = {
  shellStart: () => '{}',
  ranInput: () => undefined,
  refused: () => true,
};

const NOT_YET = 'the OpenCode bridge does not claim a rewritten tool input until slice 3 proves the host runs one';

const NO_BYPASS = "OpenCode 2.5.1 has no config setting that turns every prompt off; --auto is a CLI flag teamrig's launcher never passes";

/** OpenCode tells a run only its session id, by `OPENCODE_SESSION_ID`, and nothing else of its identity. */
const launcherWorld: LauncherWorld = {
  env: ({ sessionId }) => (sessionId === undefined ? {} : { OPENCODE_SESSION_ID: sessionId }),
  sessionProcess: { name: 'opencode.exe', commandLine: 'opencode' },
  forkOf: (session) => `opencode run --fork --session ${session}`,
  backgroundJob: (session) => [{ name: 'opencode.exe', commandLine: `opencode run --session ${session}` }],
  places: { tab: {}, background: {}, elsewhere: {} },
};

const ONLY_THE_ID = "OpenCode tells only the session's id, by OPENCODE_SESSION_ID: no start folder, start word, kind or forced effort";

/** One model line OpenCode lists, a second, and a name with no provider it cannot place. */
const modelsWorld: ModelsWorld = { model: 'opencode/model-one', otherModel: 'opencode/model-two', unplaced: 'model-unknown' };

/** An OpenCode session id and teamrig's plugin as its own package. */
const stepsWorld: StepsWorld = { session: 'ses_probe', plugin: 'teamrig', marketplace: 'teamrig' };

const NO_MODE = 'OpenCode hook inputs carry no permission mode: its permissions are evaluated separately';

/** A hook input the shim sees for `tool.execute.before`; OpenCode does not put a permission mode in its payload. */
const modeInput = (extra: Readonly<Record<string, unknown>> = {}) =>
  JSON.stringify({ __teamrig_host: 'tool.execute.before', sessionID: 'ses_probe', tool: 'read', input: {}, ...extra });

const permissionModeWorld: PermissionModeWorld = {
  // The mode is a placeholder for the two left-out cases: OpenCode's input itself carries none, so untold runs below.
  recorded: [{ input: modeInput(), mode: 'ask' }],
  withWord: (word) => modeInput({ mode: word }),
  withoutMode: () => modeInput(),
};

const BOUND = [
  bind({
    contract: PERMISSION_MODE_CONTRACT,
    make: () => ({ port: hookBridge(toolCallShape('linux')), world: permissionModeWorld }),
    without: {
      'permission-mode.reads-recorded': NO_MODE,
      'permission-mode.exact-words': NO_MODE,
    },
  }),
  bind({
    contract: SANDBOX_WRITER_CONTRACT,
    make: () => ({ port: hookBridge(toolCallShape('linux')), world }),
    without: {
      'sandbox-writer.declares-rewrite': NOT_YET,
      'sandbox-writer.call-id': NOT_YET,
      'sandbox-writer.session': NOT_YET,
      'sandbox-writer.runs-rewrite': NOT_YET,
      'sandbox-writer.refuses': NOT_YET,
    },
  }),
  bind({
    contract: PERMISSIONS_CONTRACT,
    make: () => ({ port: opencodePermissions({ env: {}, platform: 'linux' }, hostPaths({}, 'linux')), world: opencodePermissionsWorld }),
    without: { 'permissions.names-bypass': NO_BYPASS },
  }),
  bind({
    contract: LAUNCHER_CONTRACT,
    make: () => ({ port: (env) => sessionLauncher(env), world: launcherWorld }),
    without: {
      'launcher.tells-identity': ONLY_THE_ID,
      'launcher.blank-tells-nothing': ONLY_THE_ID,
      'launcher.launch-args': 'OpenCode has no effort, settings-file or title flag on its launch line (sessions.open is partial)',
      'launcher.reads-background-job': 'OpenCode has one shared server and no background job host of its own (sessions.process is partial)',
      'launcher.session-place': 'OpenCode tells no start word or session kind, so no place is read',
    },
  }),
  bind({
    contract: MODELS_CONTRACT,
    make: () => ({ port: hostModels, world: modelsWorld }),
    without: {
      'models.lead-default': 'OpenCode has no single model family across providers: the adapter pins no lead model (sessions.open is partial)',
    },
  }),
  bind({ contract: STEPS_CONTRACT, make: () => ({ port: hostSteps('linux'), world: stepsWorld }) }),
];

describeContracts({ side: 'host', declaration, bound: BOUND });

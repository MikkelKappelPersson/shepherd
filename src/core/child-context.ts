/**
 * Child-session detection shared by the two pi entry points.
 *
 * The parent extension (index.ts) and the in-tab child extension
 * (src/extension/shepherd-done.ts) both register a `shepherd_message` tool
 * with different semantics, and pi treats a duplicate tool name as a fatal
 * extension load error. Exactly one surface may register per session:
 *
 *   - launched sheep sessions carry child capability env vars (set by the
 *     launch script in writePiLaunchFiles) — the child surface registers and
 *     the parent surface stays silent;
 *   - every other session (a plain parent pi, or a manual
 *     `pi -e src/extension/shepherd-done.ts`) — the parent surface registers
 *     and the child surface stays silent.
 *
 * Both entry points must use this one predicate so the two guards can never
 * disagree, regardless of extension load order or which env vars survived.
 * `PI_SHEPHERD_SESSION` is the canonical marker (exported by every launch
 * script); the rest cover partial/manual child setups that have a broker
 * capability or a delegated task but no session file handoff.
 */

const CHILD_ENV_MARKERS = [
  'PI_SHEPHERD_SESSION',
  'PI_SHEPHERD_AGENT_ID',
  'PI_SHEPHERD_BROKER_ID',
  'PI_SHEPHERD_TASK_ID',
] as const;

/** True when this process runs as a launched shepherd child (a sheep). */
export function isShepherdChildContext(env: NodeJS.ProcessEnv = process.env): boolean {
  return CHILD_ENV_MARKERS.some(name => Boolean(env[name]));
}

import { runAgyTurn } from './agy.mjs';
import { runCodexTurn } from './codex.mjs';

export function createEngineRegistry(customRunners = {}) {
  const runners = {
    agy: runAgyTurn,
    codex: runCodexTurn,
    ...customRunners,
  };

  return {
    has(engine) {
      return typeof runners[engine] === 'function';
    },
    async run(engine, params) {
      const fn = runners[engine];
      if (!fn) {
        throw new Error(`No runner registered for engine "${engine}".`);
      }
      return fn(params);
    },
  };
}

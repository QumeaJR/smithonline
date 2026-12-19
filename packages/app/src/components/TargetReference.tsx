import { complex } from '@smithonline/core';
import { useDesignStore } from '../store/useDesignStore';
import { Button } from './ui/Button';

/** The same toggle in the ladder and Auto match. A typed target is always fixed. */
export function TargetReference() {
  const linked = useDesignStore((s) => s.design.target === null);
  const z0 = useDesignStore((s) => s.design.z0);
  const setTarget = useDesignStore((s) => s.setTarget);
  return (
    <Button
      size="sm"
      pressed={linked}
      onClick={() => setTarget(linked ? complex(z0, 0) : null)}
      title={
        linked
          ? `Target follows Z0. Turn off to fix it at ${z0} Ω.`
          : `Replace the fixed target with Z0 (${z0} Ω) and follow changes.`
      }
    >
      Follow Z0
    </Button>
  );
}
